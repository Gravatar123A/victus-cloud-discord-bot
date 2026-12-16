import { ChannelType, AttachmentBuilder, PermissionFlagsBits, EmbedBuilder } from 'discord.js';
import type { Message } from 'discord.js';
import { config } from '../config.js';
import { supabase } from '../services/supabase.js';
import { groqAi } from '../services/groqAi.js';
import { loadAiImages } from '../services/aiImages.js';
import { victusAiActions } from '../services/victusAiActions.js';
import type { Event } from '../types/index.js';
import { logger } from '../utils/logger.js';
import { formatAiMessage } from '../utils/aiMessages.js';
import { isChannelSummoned } from '../services/summonedChannels.js';
import { handleDiscordTicketMessage } from '../services/discordTicketMessages.js';
import { awardMessageXp } from '../services/activityXp.js';
import { PrefixInteraction, translateV2Components } from '../utils/prefixInteraction.js';
import { checkBurstLimit, checkCooldown } from '../middleware/rateLimit.js';
import { ComponentsV2 } from '../embeds/componentsV2.js';
import { calculateLevel } from '../utils/vccrs.js';
import { buildFinalEmbedPayload } from '../commands/embed.js';
import { bridgeDiscordMessageToWeb } from '../services/chatBridge.js';
import { automodService } from '../services/automodService.js';
import { memberStatsService } from '../services/memberStatsService.js';
import { recordWrappedMessage } from '../services/wrappedActivity.js';
import { ticketTranslationService } from '../services/ticketTranslationService.js';
import { levelSettings } from '../services/levelSettings.js';
import { antigravityPipeline } from '../services/antigravityPipeline.js';
import { afkService } from '../services/afkService.js';
import { reputationService } from '../services/reputation.js';

import { createProcessingEmbed, createResultEmbeds } from '../embeds/antigravityEmbeds.js';
import { viralExpansionService } from '../services/viralExpansionService.js';
import { isVictusStaffOrAdmin } from '../utils/staffAuth.js';
import { hubBridgeService } from '../services/hubBridgeService.js';
import { countingService } from '../services/countingService.js';
import { gtnService } from '../services/gtnService.js';
import { unscrambleService } from '../services/unscrambleService.js';
import { compromisedAccountGuard } from '../services/compromisedAccountGuard.js';
import { aiConversationMemory } from '../services/aiConversationMemory.js';
import { victusAiConfigured } from '../services/victusAiCompletion.js';
import { getAiMemory, recordAiTurn } from '../services/victusAiContext.js';


const SETTINGS_TTL_MS = 20_000;
const MAX_QUEUE_DEPTH = 3;

const aiChannelCache = new Map<string, { channelId: string; expiresAt: number }>();

// Per-user serial queue: a message that arrives while the previous one is still
// being answered (slow free AI key) is queued and answered in order, instead of
// being silently dropped by a cooldown.
const userChains = new Map<string, Promise<unknown>>();
const userQueueDepth = new Map<string, number>();

function enqueuePerUser(userId: string, task: () => Promise<void>): boolean {
    const depth = userQueueDepth.get(userId) || 0;
    if (depth >= MAX_QUEUE_DEPTH) return false; // too many already pending; drop the overflow
    userQueueDepth.set(userId, depth + 1);
    const prev = userChains.get(userId) || Promise.resolve();
    const next = prev
        .then(task)
        .catch(() => { /* errors are handled inside the task */ })
        .finally(() => userQueueDepth.set(userId, Math.max(0, (userQueueDepth.get(userId) || 1) - 1)));
    userChains.set(userId, next);
    return true;
}

async function getAiChannelId(guildId: string): Promise<string> {
    const cached = aiChannelCache.get(guildId);
    if (cached && cached.expiresAt > Date.now()) return cached.channelId;

    const settings = await supabase.getBotSettings(guildId).catch(() => null);
    const channelId = settings?.ai_channel_id || config.bot.aiChannelId || '';
    aiChannelCache.set(guildId, {
        channelId,
        expiresAt: Date.now() + SETTINGS_TTL_MS,
    });

    return channelId;
}

function buildPromptFromMessage(message: Message): string {
    const content = message.content.trim();
    const attachments = [...message.attachments.values()]
        .slice(0, 5)
        .map((attachment) => `${attachment.name || 'attachment'} (${attachment.contentType || 'unknown type'})`)
        .join(', ');

    if (content && attachments) return `${content}\n\nAttachments: ${attachments}`;
    if (content) return content;
    if (attachments) return `The user sent attachments and may need support: ${attachments}`;
    return '';
}

async function replyWithAi(message: Message, prompt: string, publicReply: boolean, fallbackMessage: string): Promise<void> {
    try {
        if ('sendTyping' in message.channel) {
            await message.channel.sendTyping().catch(() => undefined);
        }

        const images = await loadAiImages(message.attachments.values());
        const actionResult = images.length ? { handled: false as const } : await victusAiActions.tryHandle(prompt, {
            discordId: message.author.id,
            publicReply,
        });

        if (actionResult.handled) {
            let content = actionResult.content;
            if (publicReply && actionResult.dmContent) {
                const dmSent = await message.author.send({
                    content: formatAiMessage(actionResult.dmContent),
                }).then(() => true).catch(() => false);

                if (!dmSent) {
                    content = 'That is private account info, so DM me for the answer. I could not open DMs with you from here.';
                }
            }

            await message.reply({
                content: formatAiMessage(content),
                allowedMentions: { repliedUser: false },
            });
            const actionSession = aiConversationMemory.getSessionId(message.channelId, message.author.id,
                message.channel.type === ChannelType.DM, message.channel.isThread());
            const actionScope = publicReply ? 'public' : 'private';
            void recordAiTurn(message.author.id, actionSession, actionScope, 'user', prompt).catch((error) =>
                logger.warn('Victus AI memory write failed:', error));
            void recordAiTurn(message.author.id, actionSession, actionScope, 'assistant', content).catch((error) =>
                logger.warn('Victus AI memory write failed:', error));
            return;
        }

        const isDm = message.channel.type === ChannelType.DM;
        const isThread = message.channel.isThread();
        const sessionId = aiConversationMemory.getSessionId(message.channelId, message.author.id, isDm, isThread);

        // If the user's message is a Discord reply, fetch the referenced message for instant context
        let effectivePrompt = prompt;
        if (message.reference?.messageId) {
            try {
                const refMsg = await message.channel.messages.fetch(message.reference.messageId).catch(() => null);
                if (refMsg && refMsg.content) {
                    const authorName = refMsg.author.id === message.client.user?.id ? 'Victus AI' : refMsg.author.username;
                    const refSnippet = refMsg.content.slice(0, 250).trim();
                    effectivePrompt = `[Replying to ${authorName}: "${refSnippet}"]\n\n${prompt}`;
                }
            } catch {
                // Ignore reference fetch errors
            }
        }

        const history = aiConversationMemory.getHistory(sessionId);
        const scope = publicReply ? 'public' : 'private';
        const [memory, linked] = await Promise.all([
            getAiMemory(message.author.id, sessionId, scope, prompt).catch(() => ''),
            supabase.getLinkedAccount(message.author.id).catch(() => null),
        ]);
        const profile = linked ? await supabase.getUserProfile(linked.user_id).catch(() => null) : null;
        const answer = await groqAi.askVictus(effectivePrompt, {
            discordTag: message.author.tag,
            discordId: message.author.id,
            linked: !!linked,
            profile,
            publicReply,
            channelName: 'name' in message.channel ? (message.channel as any).name : undefined,
            guildName: message.guild?.name,
            guildId: message.guildId || config.bot.supportGuildId,
            history,
            memory,
            images,
        });

        // Store conversation turns in memory
        aiConversationMemory.addTurn(sessionId, 'user', prompt);
        aiConversationMemory.addTurn(sessionId, 'assistant', answer);
        await recordAiTurn(message.author.id, sessionId, scope, 'user', prompt).catch((error) =>
            logger.warn('Victus AI memory write failed:', error));
        await recordAiTurn(message.author.id, sessionId, scope, 'assistant', answer).catch((error) =>
            logger.warn('Victus AI memory write failed:', error));

        await message.reply({
            content: formatAiMessage(answer),
            allowedMentions: { repliedUser: false },
        });
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        logger.warn(`${publicReply ? 'AI channel response' : 'AI DM response'} unavailable: ${reason}`);
        const imageError = /^(Use a PNG|Each AI image|The image must|Could not download an attached image|Could not read an attached image|An attached image)/.test(reason);
        await message.reply({
            content: imageError ? reason : fallbackMessage,
            allowedMentions: { repliedUser: false },
        }).catch(() => undefined);
    }
}

function formatDurationMs(ms: number): string {
    const secs = Math.floor(ms / 1000);
    if (secs < 60) return `${secs}s`;
    const mins = Math.floor(secs / 60);
    if (mins < 60) return `${mins}m`;
    const hrs = Math.floor(mins / 60);
    const remainingMins = mins % 60;
    return `${hrs}h ${remainingMins}m`;
}

async function handleStaffAiMessage(message: Message): Promise<void> {
    try {
        if ('sendTyping' in message.channel) {
            await message.channel.sendTyping().catch(() => undefined);
        }

        const taskText = message.content.trim() || 'Please inspect the attached file(s) and follow up.';
        const processingEmbed = createProcessingEmbed(taskText, message.author.tag, message.attachments.size > 0);
        const statusMsg = await message.reply({
            components: [ComponentsV2.embedToContainer(processingEmbed)],
            flags: ComponentsV2.IS_COMPONENTS_V2,
            allowedMentions: { repliedUser: false },
        });

        const result = await antigravityPipeline.executeTask({
            prompt: taskText,
            userId: message.author.id,
            userTag: message.author.tag,
            channelOrThreadId: message.channelId,
            attachments: [...message.attachments.values()],
        });

        const { embeds, components } = createResultEmbeds(result, {
            task: taskText,
            userTag: message.author.tag,
        });

        const resultContainers = embeds.map((e) => ComponentsV2.embedToContainer(e));
        if (components.length > 0 && resultContainers.length > 0) {
            for (const row of components) resultContainers[resultContainers.length - 1].addActionRowComponents(row);
        }
        await statusMsg.edit({
            components: resultContainers,
            flags: ComponentsV2.IS_COMPONENTS_V2,
        });
    } catch (err: any) {
        logger.error('[StaffAI] Error handling message in staff session:', err);
        await message.reply({
            content: `❌ **Antigravity Pipeline Error:** ${err?.message || 'Execution failed.'}`,
            allowedMentions: { repliedUser: false },
        }).catch(() => undefined);
    }
}

export const messageCreateEvent: Event = {
    name: 'messageCreate',
    async execute(message: Message) {
        // Mirror the public #general channel to the website public chat.
        // Fire-and-forget; the bridge self-guards against bot/webhook echo.
        void bridgeDiscordMessageToWeb(message);

        // Mirror Discord chat messages in the linked hub channel to the Minecraft Main Hub.
        void hubBridgeService.relayDiscordToMinecraft(message);

        if (message.author.bot) return;

        if (message.inGuild()) {
            const compromisedHandled = await compromisedAccountGuard.inspect(message).catch((error) => {
                logger.error(`Compromised-account guard failed for ${message.id}:`, error);
                return false;
            });
            if (compromisedHandled) return;

            const moderated = await automodService.inspectMessage(message).catch((error) => {
                logger.debug(`Moderation inspection failed for ${message.id}: ${(error as Error).message}`);
                return false;
            });
            if (moderated) return;
            recordWrappedMessage(message);

            // Ticket replies must not wait for counting, games, AFK, prefix commands,
            // XP, or staff AI handlers. Those paths can each do database/network IO.
            // Keep prefixed commands on the normal path (e.g. !translate).
            if (/^ticket-\d+$/i.test(message.channel.name) &&
                !/^[!/]/.test(message.content.trim())) {
                const ticketHandled = await handleDiscordTicketMessage(message);
                if (ticketHandled) return;
            }

            // Viral Expansion: Record message for chat velocity, airdrops, wild mobs & Guild Battle Pass XP
            viralExpansionService.recordChatMessage(message).catch(() => {});

            // Counting Game: Process message if in active counting channel
            const countingHandled = await countingService.handleMessage(message).catch((err) => {
                logger.error('Error handling counting message:', err);
                return false;
            });
            if (countingHandled) return;

            // Guess The Number Game: Process guess if in active GTN channel
            const gtnHandled = await gtnService.handleMessage(message).catch((err) => {
                logger.error('Error handling GTN message:', err);
                return false;
            });
            if (gtnHandled) return;

            // Unscramble Game: Process guess if in active Unscramble channel
            const unscrambleHandled = await unscrambleService.handleMessage(message).catch((err) => {
                logger.error('Error handling Unscramble message:', err);
                return false;
            });
            if (unscrambleHandled) return;
        }


        // --- AFK System (Fast In-Memory, Zero Supabase Overhead) ---
        if (message.inGuild()) {
            const guildId = message.guildId!;
            
            // 1. Check if the message sender is returning from AFK
            try {
                const afkData = await afkService.removeAfk(guildId, message.author.id);
                if (afkData) {
                    const durationMs = Date.now() - new Date(afkData.timestamp).getTime();
                    const durationStr = formatDurationMs(durationMs);
                    
                    const welcomeEmbed = new EmbedBuilder()
                        .setColor(0x8b5cf6) // Purple
                        .setTitle(`Welcome back, ${message.author.username}!`)
                        .setThumbnail(message.author.displayAvatarURL())
                        .setDescription('🔮 You are no longer AFK.')
                        .addFields(
                            { name: 'You were AFK for', value: `**${durationStr}**`, inline: true },
                            { name: 'Reason', value: afkData.reason || 'AFK', inline: true }
                        );

                    const loggedMentions = afkData.mentions || [];
                    if (loggedMentions.length > 0) {
                        const mentionList = loggedMentions
                            .map((m: any) => `› **${m.authorTag || m.username || m.tag || m.authorName || 'Unknown User'}** in <#${m.channelId}>: [Jump to Message](https://discord.com/channels/${guildId}/${m.channelId}/${m.messageId}) (<t:${Math.floor(new Date(m.timestamp).getTime() / 1000)}:R>)`)
                            .slice(0, 10)
                            .join('\n');
                        welcomeEmbed.addFields({ name: '📝 Mentions while you were AFK', value: mentionList, inline: false });
                    } else {
                        welcomeEmbed.addFields({ name: '📝 Mentions while you were AFK', value: 'No one mentioned you while you were away.', inline: false });
                    }

                    await message.reply({ components: [ComponentsV2.embedToContainer(welcomeEmbed)], flags: ComponentsV2.IS_COMPONENTS_V2 }).catch(() => {});
                }
            } catch (err) {
                logger.error('Error handling sender AFK return:', err);
            }

            // 2. Check if the message mentions anyone who is AFK
            if (message.mentions.users.size > 0) {
                for (const [mentionedId, mentionedUser] of message.mentions.users) {
                    if (mentionedId === message.author.id || mentionedUser.bot) continue;
                    
                    try {
                        const afkData = afkService.getAfk(guildId, mentionedId);
                        if (afkData) {
                            // Send AFK notification in the channel
                            const afkEmbed = new EmbedBuilder()
                                .setColor(0x6366f1)
                                .setDescription(`🔍 **${mentionedUser.username}** is currently AFK: **${afkData.reason || 'AFK'}** (<t:${Math.floor(new Date(afkData.timestamp).getTime() / 1000)}:R>)`);
                            await message.reply({ components: [ComponentsV2.embedToContainer(afkEmbed)], flags: ComponentsV2.IS_COMPONENTS_V2 }).catch(() => {});

                            // Log the mention into their AFK data
                            afkService.addMention(guildId, mentionedId, {
                                authorTag: message.author.tag || message.author.username,
                                username: message.author.username,
                                content: message.content.slice(0, 100),
                                channelId: message.channelId,
                                messageId: message.id,
                                timestamp: new Date().toISOString()
                            });
                        }
                    } catch (err) {
                        logger.error(`Error logging AFK mention for user ${mentionedId}:`, err);
                    }
                }
            }
        }

        // Get guild specific prefix or default to '!'
        let prefix = '!';
        if (message.inGuild()) {
            const settings = await supabase.getBotSettings(message.guildId).catch(() => null);
            if (settings?.prefix) {
                prefix = settings.prefix;
            }
        }

        const botId = message.client.user?.id;
        const mentionPrefix = botId ? `<@${botId}>` : null;
        const mentionNickPrefix = botId ? `<@!${botId}>` : null;

        let isCommand = false;
        let commandPrefix = '';

        const content = message.content.trim();

        if (content.startsWith(prefix)) {
            isCommand = true;
            commandPrefix = prefix;
        } else if (mentionPrefix && content.startsWith(mentionPrefix)) {
            isCommand = true;
            commandPrefix = mentionPrefix;
        } else if (mentionNickPrefix && content.startsWith(mentionNickPrefix)) {
            isCommand = true;
            commandPrefix = mentionNickPrefix;
        }

        if (isCommand) {
            if (!checkBurstLimit(message.author.id)) return;
            const rawArgs = content.slice(commandPrefix.length).trim();
            if (rawArgs.length > 0) {
                const args: string[] = [];
                const regex = /[^\s"']+|"([^"]*)"|'([^']*)'/g;
                let match;
                while ((match = regex.exec(rawArgs)) !== null) {
                    args.push(match[1] || match[2] || match[0]);
                }

                let commandName = args.shift()?.toLowerCase();
                if (commandName === 'lb') commandName = 'leaderboard';
                if (commandName === 'scramble' || commandName === 'wordscramble') commandName = 'unscramble';
                if (commandName === 'resourcesync' || commandName === 'modrinthsync' || commandName === 'resource_sync') commandName = 'resource-sync';

                if (commandName === 'translate') {
                    const ticket = await supabase.getTicketByChannel(message.channelId).catch(() => null);
                    if (!ticket) {
                        await message.reply('⚠️ The `!translate` command can only be used inside a ticket channel.').catch(() => {});
                        return;
                    }
                    const settings = await supabase.getBotSettings(message.guildId!).catch(() => null);
                    const staffRoleIds = [
                        ...(settings?.ticket_staff_role_ids || []),
                        ...(settings?.ticket_admin_role_ids || []),
                    ];
                    const isStaff = !!message.member && (
                        message.member.permissions?.has?.(PermissionFlagsBits.Administrator) ||
                        staffRoleIds.some((id: string) => message.member?.roles.cache.has(id))
                    );
                    const isOwner = message.author.id === ticket.discord_id;
                    if (!isStaff && !isOwner) {
                        await message.reply('⛔ Only staff or the ticket creator can manage ticket translation.').catch(() => {});
                        return;
                    }

                    const subAction = (args[0] || 'toggle').toLowerCase();
                    if (subAction === 'off' || subAction === 'disable' || subAction === 'pause') {
                        const updated = await ticketTranslationService.toggleTranslation(message.channelId, false);
                        await message.reply(`⏸️ **Live Translation Paused.** Translation disabled by <@${message.author.id}>.`).catch(() => {});
                        return;
                    }
                    if (subAction === 'on' || subAction === 'enable' || subAction === 'resume') {
                        const updated = await ticketTranslationService.toggleTranslation(message.channelId, true);
                        await message.reply(`🟢 **Live Translation Resumed!** Auto-translating between **${updated?.languageEmoji} ${updated?.languageName}** and **🇬🇧 English**.`).catch(() => {});
                        return;
                    }
                    if (subAction === 'toggle') {
                        const updated = await ticketTranslationService.toggleTranslation(message.channelId);
                        await message.reply(
                            updated?.enabled
                                ? `🟢 **Live Translation Resumed!** Auto-translating between **${updated.languageEmoji} ${updated.languageName}** and **🇬🇧 English**.`
                                : `⏸️ **Live Translation Paused.** Translation disabled by <@${message.author.id}>.`
                        ).catch(() => {});
                        return;
                    }

                    // Otherwise treat subAction as language code/name (e.g. !translate es or !translate spanish)
                    const lang = ticketTranslationService.getLanguage(subAction);
                    const updated = await ticketTranslationService.setLanguage(message.channelId, ticket.id, ticket.discord_id, lang.code, lang.code !== 'en');
                    const card = ticketTranslationService.buildLanguageSelector(ticket.id, ticket.discord_id, updated);
                    await message.reply({
                        content: `🌐 **Ticket translation updated!** Language set to **${updated.languageEmoji} ${updated.languageName}** (${updated.enabled ? '🟢 Enabled' : '⏸️ Disabled'}).`,
                    }).catch(() => {});
                    await (message.channel as any).send({
                        components: [card],
                        flags: ComponentsV2.IS_COMPONENTS_V2,
                    }).catch(() => undefined);
                    return;
                }

                if (commandName === 'levelchannel' || commandName === 'levelupchannel') {
                    const isStaff = !!message.member && (
                        message.member.permissions?.has?.(PermissionFlagsBits.Administrator) ||
                        message.member.permissions?.has?.(PermissionFlagsBits.ManageGuild)
                    );
                    if (!isStaff) {
                        await message.reply('⛔ Only administrators can configure the level announcements channel.').catch(() => {});
                        return;
                    }

                    const targetArg = args[0];
                    if (!targetArg) {
                        const currentId = await levelSettings.getChannelId(message.guildId!);
                        await message.reply(`📢 Level announcements are currently broadcast to <#${currentId}>. Use \`!levelchannel <#channel>\` to change it.`).catch(() => {});
                        return;
                    }

                    const channelId = targetArg.replace(/[<#>]/g, '');
                    const channel = message.guild?.channels.cache.get(channelId);
                    if (!channel || !channel.isTextBased()) {
                        await message.reply('❌ Please specify a valid text channel in this server, e.g. `!levelchannel #announcements`.').catch(() => {});
                        return;
                    }

                    await levelSettings.setChannelId(message.guildId!, channel.id);
                    await message.reply(`✅ Level-up and rank-up announcements will now be sent to <#${channel.id}>.`).catch(() => {});
                    return;
                }

                if (commandName) {
                    // Check standard commands
                    const command = message.client.commands.get(commandName);
                    if (command) {
                        {
                            const remaining = checkCooldown({ user: message.author } as any, commandName, command.cooldown || 2);
                            if (remaining > 0) {
                                const container = ComponentsV2.warningContainer(
                                    'Slow Down!',
                                    `Please wait **${remaining}** second${remaining > 1 ? 's' : ''} before using this command again.`
                                );
                                await message.reply(translateV2Components({ components: [container], flags: ComponentsV2.IS_COMPONENTS_V2 })).catch(() => {});
                                return;
                            }
                        }

                        if (command.requiresLink) {
                            const linked = await supabase.getLinkedAccount(message.author.id).catch(() => null);
                            if (!linked) {
                                const container = ComponentsV2.warningContainer(
                                    'Account Link Required',
                                    'This command requires you to link your Discord account to Victus Cloud. Use `/link` to start.'
                                );
                                await message.reply(translateV2Components({ components: [container], flags: ComponentsV2.IS_COMPONENTS_V2 })).catch(() => {});
                                return;
                            }
                        }

                        if (command.adminOnly) {
                            const isStaff = await isVictusStaffOrAdmin(message.author, message.client);
                            if (!isStaff) {
                                const container = ComponentsV2.errorContainer(
                                    'Permission Denied',
                                    'This command controls Victus Cloud platform infrastructure and is strictly restricted to verified platform administrators.'
                                );
                                await message.reply(translateV2Components({ components: [container], flags: ComponentsV2.IS_COMPONENTS_V2 })).catch(() => {});
                                return;
                            }
                        }

                        try {
                            const prefixInteraction = new PrefixInteraction(message, commandName, args, command.data.toJSON());
                            logger.info(`Prefix Command: ${prefix}${commandName} by ${message.author.tag} (${message.author.id})`);
                            await command.execute(prefixInteraction as any);
                        } catch (error) {
                            logger.error(`Error running prefix command ${commandName}:`, error);
                            await message.reply('⚠️ An error occurred while executing this command.').catch(() => {});
                        }
                        return;
                    }

                    // Check custom commands
                    if (message.inGuild()) {
                        const customCmd = await supabase.getCustomCommand(message.guildId, commandName);
                        if (customCmd && customCmd.enabled) {
                            if (customCmd.cooldown > 0) {
                                const remaining = checkCooldown({ user: message.author } as any, `custom:${commandName}`, customCmd.cooldown);
                                if (remaining > 0) {
                                    const container = ComponentsV2.warningContainer(
                                        'Slow Down!',
                                        `Please wait **${remaining}** second${remaining > 1 ? 's' : ''} before using this command again.`
                                    );
                                    await message.reply(translateV2Components({ components: [container], flags: ComponentsV2.IS_COMPONENTS_V2 })).catch(() => {});
                                    return;
                                }
                            }

                            if (customCmd.permissions && customCmd.permissions.length > 0) {
                                const member = message.member;
                                const hasRole = member?.roles.cache.some(role => customCmd.permissions.includes(role.id));
                                const isAdmin = member?.permissions.has(PermissionFlagsBits.Administrator);
                                if (!hasRole && !isAdmin) {
                                    const container = ComponentsV2.errorContainer(
                                        'Permission Denied',
                                        'You do not have the required roles to run this custom command.'
                                    );
                                    await message.reply(translateV2Components({ components: [container], flags: ComponentsV2.IS_COMPONENTS_V2 })).catch(() => {});
                                    return;
                                }
                            }

                            let replyText = customCmd.reply_content;
                            let xp = 0;
                            let level = 1;
                            let coins = 0;
                            if (replyText.includes('{member.level}') || replyText.includes('{member.xp}') || replyText.includes('{member.coins}')) {
                                const linked = await supabase.getLinkedAccount(message.author.id).catch(() => null);
                                if (linked) {
                                    const profile = await supabase.getUserProfile(linked.user_id).catch(() => null);
                                    if (profile) {
                                        xp = Number(profile.total_xp ?? 0);
                                        level = calculateLevel(xp);
                                        coins = Number(profile.total_cp ?? 0);
                                    }
                                }
                            }

                            const variableMap: Record<string, string> = {
                                '{user}': `<@${message.author.id}>`,
                                '{user.name}': message.author.username,
                                '{user.id}': message.author.id,
                                '{guild}': message.guild?.name || 'this server',
                                '{channel}': `<#${message.channelId}>`,
                                '{member.level}': String(level),
                                '{member.xp}': String(xp),
                                '{member.coins}': String(coins),
                            };

                            for (const [vKey, vVal] of Object.entries(variableMap)) {
                                replyText = replyText.replace(new RegExp(vKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), vVal);
                            }

                            if (customCmd.reply_type === 'text') {
                                await message.reply({ content: replyText }).catch(() => {});
                            } else if (customCmd.reply_type === 'embed') {
                                try {
                                    let embedPayload;
                                    try {
                                        embedPayload = JSON.parse(replyText);
                                    } catch {
                                        embedPayload = { components: [ComponentsV2.infoContainer(customCmd.name, replyText)], flags: ComponentsV2.IS_COMPONENTS_V2 };
                                    }
                                    await message.reply(embedPayload).catch(() => {});
                                } catch {
                                    await message.reply({ content: replyText }).catch(() => {});
                                }
                            } else if (customCmd.reply_type === 'custom_embed') {
                                try {
                                    const embed = await supabase.getCustomEmbed(message.guildId!, replyText);
                                    if (embed) {
                                        const payload = buildFinalEmbedPayload(embed);
                                        await message.reply({ components: [payload], flags: ComponentsV2.IS_COMPONENTS_V2 }).catch(() => {});
                                    } else {
                                        await message.reply({ content: `❌ Linked custom embed template **\`${replyText}\`** not found.` }).catch(() => {});
                                    }
                                } catch (error) {
                                    logger.error('Failed to send custom command embed:', error);
                                    await message.reply({ content: '⚠️ Failed to load the custom embed response.' }).catch(() => {});
                                }
                            } else if (customCmd.reply_type === 'image') {
                                await message.reply({ files: [new AttachmentBuilder(replyText)] }).catch(() => {});
                            } else if (customCmd.reply_type === 'message') {
                                await message.reply({ content: replyText }).catch(() => {});
                            }
                            return;
                        }
                    }
                }
            }
        }

        // Award XP for guild activity to linked users (per-user cooldown applied
        // inside awardMessageXp). Skip DMs, system messages and command-like
        // messages (slash commands aren't messageCreate, but ignore prefix too).
        if (message.inGuild() && !message.system) {
            const looksLikeCommand = content.startsWith('/') || content.startsWith(prefix);
            if (!looksLikeCommand) {
                void awardMessageXp(message.author.id, message.guildId ?? undefined, message.channelId).catch(() => undefined);
                void memberStatsService.recordMessage(message.guildId!, message.author.id).catch(() => undefined);
                // Reputation: gratitude replies crediting a helper, plus sustained-conversation reps.
                void reputationService.handleMessage(message).catch(() => undefined);
            }
        }

        // Antigravity Staff Work Pipeline Check:
        // Automatically respond if message is in the designated staff AI channel or an active Antigravity thread/session
        const isStaffAiChannel = !!config.antigravity.staffChannelId && message.channelId === config.antigravity.staffChannelId;
        const hasActiveStaffSession = !!antigravityPipeline.getSession(message.channelId);
        const isStaffAiThread = message.channel.isThread() && message.channel.name.startsWith('staffai-');

        if (config.antigravity.enabled && message.inGuild() && (isStaffAiChannel || hasActiveStaffSession || isStaffAiThread)) {
            const isStaff = (await isVictusStaffOrAdmin(message.author, message.client));
            if (isStaff) {
                if (message.content.trim().length > 0 || message.attachments.size > 0) {
                    await handleStaffAiMessage(message);
                    return;
                }
            }
        }

        const summoned = message.inGuild() ? isChannelSummoned(message.channelId) : false;

        const ticketHandled = await handleDiscordTicketMessage(message);
        if (ticketHandled && !summoned) return;

        if (!victusAiConfigured()) return;

        if (message.channel.type === ChannelType.DM) {
            const prompt = buildPromptFromMessage(message);
            if (!prompt || prompt.length < 1) return;

            enqueuePerUser(message.author.id, () => replyWithAi(
                message,
                prompt,
                false,
                'Victus AI could not answer your DM right now. Please try again in a moment or open a support ticket.'
            ));
            return;
        }

        if (!message.inGuild()) return;

        // The AI answers in a guild channel when ANY of these is true:
        //  - the bot is directly @mentioned (works in any channel, configured or not)
        //  - the channel has been /summon-ed by staff
        //  - it's the configured AI support channel
        const isMentioned = !!botId && message.mentions.users.has(botId);
        const aiChannelId = await getAiChannelId(message.guildId);
        const isAiChannel = !!aiChannelId && message.channelId === aiChannelId;

        if (!isMentioned && !summoned && !isAiChannel) return;

        let prompt = buildPromptFromMessage(message);
        // Strip the bot mention so the AI doesn't see a raw "<@id>" token.
        if (isMentioned && botId) {
            prompt = prompt.replace(new RegExp(`<@!?${botId}>`, 'g'), '').trim();
            if (!prompt) {
                prompt = 'Hello! Introduce yourself briefly and ask how you can help.';
            }
        }
        if (!prompt || prompt.length < 1) return;

        enqueuePerUser(message.author.id, () => replyWithAi(
            message,
            prompt,
            true,
            'Victus AI could not answer this message right now. A staff member can still help here.'
        ));
    },
};
