import { ChannelType, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import type { Command } from '../types/index.js';
import { supabase } from '../services/supabase.js';
import { ComponentsV2 } from '../embeds/componentsV2.js';
import { requireAdmin } from '../middleware/requireLinked.js';
import { logger } from '../utils/logger.js';
import { config } from '../config.js';
import { levelSettings } from '../services/levelSettings.js';
import { compromisedAccountGuard } from '../services/compromisedAccountGuard.js';

export const configCommand: Command = {
    data: new SlashCommandBuilder()
        .setName('config')
        .setDescription('Configure bot settings (Admin only)')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .setDMPermission(false)
        .addSubcommand((sub) =>
            sub
                .setName('view')
                .setDescription('View current bot configuration')
        )
        .addSubcommand((sub) =>
            sub
                .setName('role')
                .setDescription('Set the role given to linked users')
                .addRoleOption((opt) =>
                    opt
                        .setName('role')
                        .setDescription('Role to assign')
                        .setRequired(true)
                )
        )
        .addSubcommand((sub) =>
            sub
                .setName('logs')
                .setDescription('Set the audit logs channel')
                .addChannelOption((opt) =>
                    opt
                        .setName('channel')
                        .setDescription('Channel for audit logs')
                        .addChannelTypes(ChannelType.GuildText)
                        .setRequired(true)
                )
        )
        .addSubcommand((sub) =>
            sub
                .setName('ai-channel')
                .setDescription('Set the channel where AI replies to normal messages')
                .addChannelOption((opt) =>
                    opt
                        .setName('channel')
                        .setDescription('Channel for automatic AI support replies')
                        .addChannelTypes(ChannelType.GuildText)
                        .setRequired(true)
                )
        )
        .addSubcommand((sub) =>
            sub
                .setName('ai-disable')
                .setDescription('Disable automatic AI replies to normal messages')
        )
        .addSubcommand((sub) =>
            sub
                .setName('moderation-enable')
                .setDescription('Enable automatic curse-word warnings')
        )
        .addSubcommand((sub) =>
            sub
                .setName('moderation-disable')
                .setDescription('Disable automatic curse-word warnings')
        )
        .addSubcommand((sub) =>
            sub
                .setName('language-channel')
                .setDescription('Store a language channel preference (no automatic language warnings)')
                .addChannelOption((opt) =>
                    opt
                        .setName('channel')
                        .setDescription('Preferred English-language channel')
                        .addChannelTypes(ChannelType.GuildText)
                        .setRequired(true)
                )
        )
        .addSubcommand((sub) =>
            sub
                .setName('languages-channel')
                .setDescription('Set the channel for messages in other languages')
                .addChannelOption((opt) =>
                    opt
                        .setName('channel')
                        .setDescription('Channel where other languages are allowed')
                        .addChannelTypes(ChannelType.GuildText)
                        .setRequired(true)
                )
        )
        .addSubcommand((sub) =>
            sub
                .setName('moderation-logs')
                .setDescription('Set the private channel for moderation logs')
                .addChannelOption((opt) =>
                    opt
                        .setName('channel')
                        .setDescription('Channel for AI moderation and escalation logs')
                        .addChannelTypes(ChannelType.GuildText)
                        .setRequired(true)
                )
        )
        .addSubcommand((sub) =>
            sub
                .setName('transcript-channel')
                .setDescription('Set the channel where ticket transcripts are posted on close')
                .addChannelOption((opt) =>
                    opt
                        .setName('channel')
                        .setDescription('Channel for ticket transcripts')
                        .addChannelTypes(ChannelType.GuildText)
                        .setRequired(true)
                )
        )
        .addSubcommand((sub) =>
            sub
                .setName('compromised-channel')
                .setDescription('Set the channel that triggers compromised-account softbans')
                .addChannelOption((opt) =>
                    opt
                        .setName('channel')
                        .setDescription('Restricted security channel; posting triggers a softban and 24-hour message deletion')
                        .addChannelTypes(ChannelType.GuildText)
                        .setRequired(true)
                )
        )
        .addSubcommand((sub) =>
            sub
                .setName('compromised-disable')
                .setDescription('Disable the compromised-account trigger channel')
        )
        .addSubcommand((sub) =>
            sub
                .setName('level-channel')
                .setDescription('Set the channel where level-up and rank-up announcements are sent')
                .addChannelOption((opt) =>
                    opt
                        .setName('channel')
                        .setDescription('Channel for level announcements')
                        .addChannelTypes(ChannelType.GuildText)
                        .setRequired(true)
                )
        ),

    async execute(interaction) {
        if (!interaction.guildId) return;

        const isAdmin = await requireAdmin(interaction);
        if (!isAdmin) return;

        await interaction.deferReply({ flags: MessageFlags.Ephemeral | ComponentsV2.IS_COMPONENTS_V2 });

        const subcommand = interaction.options.getSubcommand();

        try {
            if (subcommand === 'view') {
                const settings = await supabase.getBotSettings(interaction.guildId);
                const roleId = settings?.linked_role_id || 'Not set';
                const logChannelId = settings?.log_channel_id || 'Not set';
                const aiChannelId = settings?.ai_channel_id || config.bot.aiChannelId || 'Not set';
                const moderationLanguageChannelId = settings?.moderation_language_channel_id || 'Not set';
                const moderationOtherLanguagesChannelId = settings?.moderation_other_languages_channel_id || 'Not set';
                const moderationLogChannelId = settings?.moderation_log_channel_id || 'Not set';
                const ticketPanelChannelId = settings?.ticket_panel_channel_id || 'Not set';
                const ticketParentCategoryId = settings?.ticket_parent_category_id || 'Not set';
                const archiveChannelId = settings?.ticket_archive_channel_id || 'Not set';
                const staffRoleIds = [
                    ...new Set([
                        ...((settings?.ticket_staff_role_ids || []) as string[]),
                        ...((settings?.ticket_admin_role_ids || []) as string[]),
                    ]),
                ];

                const levelChannelId = await levelSettings.getChannelId(interaction.guildId);
                const compromisedSettings = await compromisedAccountGuard.get(interaction.guildId);
                const container = ComponentsV2.infoContainer(
                    'Bot Configuration',
                    `**Server:** ${interaction.guild?.name}\n\n` +
                    `**Linked Role:** ${roleId !== 'Not set' ? `<@&${roleId}>` : '`Not set`'}\n` +
                    `**Audit Logs:** ${logChannelId !== 'Not set' ? `<#${logChannelId}>` : '`Not set`'}\n` +
                    `**AI Support Channel:** ${aiChannelId !== 'Not set' ? `<#${aiChannelId}>` : '`Not set`'}\n` +
                    `**Curse-word Filter:** ${settings?.moderation_enabled ? '`Enabled`' : '`Disabled`'}\n` +
                    `**English Channel (no auto-warnings):** ${moderationLanguageChannelId !== 'Not set' ? `<#${moderationLanguageChannelId}>` : '`Not set`'}\n` +
                    `**Other Languages Channel (no auto-warnings):** ${moderationOtherLanguagesChannelId !== 'Not set' ? `<#${moderationOtherLanguagesChannelId}>` : '`Not set`'}\n` +
                    `**Moderation Logs:** ${moderationLogChannelId !== 'Not set' ? `<#${moderationLogChannelId}>` : '`Not set`'}\n` +
                    `**Ticket Panel Channel:** ${ticketPanelChannelId !== 'Not set' ? `<#${ticketPanelChannelId}>` : '`Not set`'}\n` +
                    `**Default Ticket Category:** ${ticketParentCategoryId !== 'Not set' ? `\`${ticketParentCategoryId}\`` : '`Not set`'}\n` +
                    `**Ticket Transcripts:** ${archiveChannelId !== 'Not set' ? `<#${archiveChannelId}>` : '`Not set`'}\n` +
                    `**Level Announcements:** ${levelChannelId ? `<#${levelChannelId}>` : '`Not set`'}\n` +
                    `**Compromised Account Trigger:** ${compromisedSettings.channelId ? `<#${compromisedSettings.channelId}>` : '`Disabled`'}\n` +
                    `**Ticket Staff Roles:** ${staffRoleIds.length ? staffRoleIds.map((roleId) => `<@&${roleId}>`).join(', ') : '`Not set`'}\n\n` +
                    `**Auto Register Commands:** ${config.bot.autoRegisterCommands ? '`Enabled`' : '`Disabled`'}`
                );

                await interaction.editReply({
                    components: [container],
                    flags: ComponentsV2.IS_COMPONENTS_V2,
                });
                return;
            }

            if (subcommand === 'role') {
                const role = interaction.options.getRole('role', true);
                const success = await supabase.updateBotSettings(interaction.guildId, {
                    linked_role_id: role.id,
                });

                if (!success) throw new Error('Database update failed');

                await interaction.editReply({
                    components: [
                        ComponentsV2.successContainer(
                            'Configuration Updated',
                            `Linked role has been set to <@&${role.id}>.`
                        ),
                    ],
                    flags: ComponentsV2.IS_COMPONENTS_V2,
                });
                return;
            }

            if (subcommand === 'logs') {
                const channel = interaction.options.getChannel('channel', true);
                const success = await supabase.updateBotSettings(interaction.guildId, {
                    log_channel_id: channel.id,
                });

                if (!success) throw new Error('Database update failed');

                await interaction.editReply({
                    components: [
                        ComponentsV2.successContainer(
                            'Configuration Updated',
                            `Audit logs will now be sent to <#${channel.id}>.`
                        ),
                    ],
                    flags: ComponentsV2.IS_COMPONENTS_V2,
                });
                return;
            }

            if (subcommand === 'ai-channel') {
                const channel = interaction.options.getChannel('channel', true);
                const success = await supabase.updateBotSettings(interaction.guildId, {
                    ai_channel_id: channel.id,
                });

                if (!success) throw new Error('Database update failed');

                await interaction.editReply({
                    components: [
                        ComponentsV2.successContainer(
                            'AI Channel Enabled',
                            `Victus AI will now reply to normal messages in <#${channel.id}>.\n\n` +
                            'Keep this to one focused support channel so it helps users without flooding chat.'
                        ),
                    ],
                    flags: ComponentsV2.IS_COMPONENTS_V2,
                });
                return;
            }

            if (subcommand === 'transcript-channel') {
                const channel = interaction.options.getChannel('channel', true);
                const success = await supabase.updateBotSettings(interaction.guildId, {
                    ticket_archive_channel_id: channel.id,
                });

                if (!success) throw new Error('Database update failed');

                await interaction.editReply({
                    components: [
                        ComponentsV2.successContainer(
                            'Transcript Channel Set',
                            `📄 Ticket transcripts will now be posted to <#${channel.id}> whenever a ticket is closed.`
                        ),
                    ],
                    flags: ComponentsV2.IS_COMPONENTS_V2,
                });
                return;
            }

            if (subcommand === 'ai-disable') {
                const success = await supabase.updateBotSettings(interaction.guildId, {
                    ai_channel_id: null,
                });

                if (!success) throw new Error('Database update failed');

                await interaction.editReply({
                    components: [
                        ComponentsV2.successContainer(
                            'AI Channel Disabled',
                            'Victus AI will no longer auto-reply to normal channel messages.'
                        ),
                    ],
                    flags: ComponentsV2.IS_COMPONENTS_V2,
                });
            }

            if (subcommand === 'moderation-enable' || subcommand === 'moderation-disable') {
                const enabled = subcommand === 'moderation-enable';
                const success = await supabase.updateBotSettings(interaction.guildId, {
                    moderation_enabled: enabled,
                });
                if (!success) throw new Error('Database update failed');
                await interaction.editReply({
                    components: [ComponentsV2.successContainer(
                        enabled ? 'Curse-word Filter Enabled' : 'Curse-word Filter Disabled',
                        enabled
                            ? 'Automatic warnings now apply only when a message contains a word in the profanity list.'
                            : 'The bot will stop automatically flagging messages. Existing warnings remain available to moderators.',
                    )],
                    flags: ComponentsV2.IS_COMPONENTS_V2,
                });
                return;
            }

            if (subcommand === 'language-channel' || subcommand === 'languages-channel' || subcommand === 'moderation-logs') {
                const channel = interaction.options.getChannel('channel', true);
                const key = subcommand === 'language-channel'
                    ? 'moderation_language_channel_id'
                    : subcommand === 'languages-channel'
                        ? 'moderation_other_languages_channel_id'
                        : 'moderation_log_channel_id';
                const label = subcommand === 'language-channel'
                    ? 'English channel preference (no automatic language warnings)'
                    : subcommand === 'languages-channel'
                        ? 'Other-languages channel preference (no automatic language warnings)'
                        : 'Moderation log channel';
                const success = await supabase.updateBotSettings(interaction.guildId, { [key]: channel.id });
                if (!success) throw new Error('Database update failed');
                await interaction.editReply({
                    components: [ComponentsV2.successContainer('Moderation Configuration Updated', `${label} is now <#${channel.id}>.`)],
                    flags: ComponentsV2.IS_COMPONENTS_V2,
                });
                return;
            }

            if (subcommand === 'compromised-channel') {
                const channel = interaction.options.getChannel('channel', true);
                await compromisedAccountGuard.setChannel(interaction.guildId, channel.id);
                await interaction.editReply({
                    components: [ComponentsV2.successContainer(
                        'Compromised-Account Trigger Enabled',
                        `Messages posted in <#${channel.id}> will trigger a softban and deletion of that account\'s messages from the previous 24 hours. Restrict this channel so only trusted moderators can post.`
                    )],
                    flags: ComponentsV2.IS_COMPONENTS_V2,
                });
                return;
            }

            if (subcommand === 'compromised-disable') {
                await compromisedAccountGuard.setChannel(interaction.guildId, null);
                await interaction.editReply({
                    components: [ComponentsV2.successContainer(
                        'Compromised-Account Trigger Disabled',
                        'The automatic compromised-account trigger channel has been disabled.'
                    )],
                    flags: ComponentsV2.IS_COMPONENTS_V2,
                });
                return;
            }

            if (subcommand === 'level-channel') {
                const channel = interaction.options.getChannel('channel', true);
                const success = await levelSettings.setChannelId(interaction.guildId, channel.id);
                if (!success) throw new Error('Failed to update level settings');

                await interaction.editReply({
                    components: [
                        ComponentsV2.successContainer(
                            'Level Announcement Channel Set',
                            `Level-up and rank-up announcements will now be sent to <#${channel.id}>.`
                        ),
                    ],
                    flags: ComponentsV2.IS_COMPONENTS_V2,
                });
                return;
            }
        } catch (error) {
            logger.error('Config command error:', error);
            await interaction.editReply({
                components: [
                    ComponentsV2.errorContainer(
                        'Configuration Error',
                        'Failed to update bot settings. Confirm the bot settings migration is applied and the service role key is valid.'
                    ),
                ],
                flags: ComponentsV2.IS_COMPONENTS_V2,
            });
        }
    },
};
