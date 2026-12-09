import { 
    ActionRowBuilder, 
    ButtonBuilder, 
    ButtonStyle, 
    ChannelSelectMenuBuilder, 
    ChannelType, 
    EmbedBuilder,
    MessageFlags, 
    PermissionFlagsBits, 
    SlashCommandBuilder 
} from 'discord.js';
import type { Command } from '../types/index.js';
import { warnSettings, WarnConfig, WarningRecord } from '../services/warnSettings.js';
import { ComponentsV2 } from '../embeds/componentsV2.js';
import { logger } from '../utils/logger.js';
import { whitelistSettings } from '../services/whitelistSettings.js';
import { enforceWarningThreshold } from '../services/moderation.js';
import { supabase } from '../services/supabase.js';

const V2 = ComponentsV2.IS_COMPONENTS_V2;
const EPH = undefined as any;

/**
 * Discord-native admin check for sensitive warn subcommands.
 * Works for both slash (ChatInputCommandInteraction) and prefix
 * (PrefixInteraction) invocations: slash exposes `memberPermissions`,
 * prefix exposes `member.permissions`.
 */
function isDiscordAdmin(interaction: any): boolean {
    const memberPerms = interaction?.memberPermissions;
    if (memberPerms?.has?.(PermissionFlagsBits.Administrator)) return true;
    const member = interaction?.member;
    if (member?.permissions?.has?.(PermissionFlagsBits.Administrator)) return true;
    return false;
}

function renderWarnDashboard(config: WarnConfig): any {
    const c = ComponentsV2.baseContainer(config.enabled ? ComponentsV2.Accents.success : ComponentsV2.Accents.warning);
    
    const text = `# ⚠️ Warning System Setup\n` +
        `Configure moderator staff warnings and logging settings.\n\n` +
        `› **Status:** ${config.enabled ? '🟢 **Enabled**' : '🔴 **Disabled**'}\n` +
        `› **Warn Logs Channel:** ${config.warnChannelId ? `<#${config.warnChannelId}>` : '*Not configured (Required)*'}\n\n` +
        `*Note: The configured warn channel is protected from deletion and will automatically recreate itself if deleted.*`;
        
    c.addTextDisplayComponents(ComponentsV2.text(text))
     .addSeparatorComponents(ComponentsV2.separator());
     
    // Row 1: Select log channel (GuildText)
    const channelSelect = new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
        new ChannelSelectMenuBuilder()
            .setCustomId('warn_wiz:channel')
            .setPlaceholder('Select warning logs channel...')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
    );
    
    // Row 2: Status Toggle Button
    const btnRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
            .setCustomId('warn_wiz:toggle_status')
            .setLabel(config.enabled ? 'Disable Warnings 🔴' : 'Enable Warnings 🟢')
            .setStyle(config.enabled ? ButtonStyle.Danger : ButtonStyle.Success)
    );
    
    c.addActionRowComponents(channelSelect);
    c.addActionRowComponents(btnRow);
    
    return c;
}

export const warnCommand: Command = {
    data: new SlashCommandBuilder()
        .setName('warn')
        .setDescription('Warnings system management')
        .setDMPermission(false)
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
        .addSubcommand(sub =>
            sub.setName('add')
                .setDescription('Warn a server member')
                .addUserOption(opt => opt.setName('user').setDescription('The user to warn').setRequired(true))
                .addStringOption(opt => opt.setName('reason').setDescription('The reason for this warning').setRequired(true))
        )
        .addSubcommand(sub =>
            sub.setName('list')
                .setDescription('View active warnings for a member')
                .addUserOption(opt => opt.setName('user').setDescription('The user to view warnings for').setRequired(true))
        )
        .addSubcommand(sub =>
            sub.setName('remove')
                .setDescription('Remove a specific warning from a user')
                .addUserOption(opt => opt.setName('user').setDescription('The user to remove warning from').setRequired(true))
                .addStringOption(opt => opt.setName('id').setDescription('The unique Warning ID').setRequired(true))
        )
        .addSubcommand(sub =>
            sub.setName('reset')
                .setDescription('Clear all warnings for a user (Admin only)')
                .addUserOption(opt => opt.setName('user').setDescription('The user to clear warnings for').setRequired(true))
        )
        .addSubcommand(sub =>
            sub.setName('setup')
                .setDescription('Open the warning system setup dashboard')
        ),

    async execute(interaction) {
        const sub = interaction.options.getSubcommand(true);
        const config = await warnSettings.get(interaction.guildId!);

        if (sub === 'setup') {
            const dashboard = renderWarnDashboard(config);
            await interaction.reply({
                components: [dashboard],
                flags: V2 | EPH
            });
            return;
        }

        if (!config.enabled) {
            await interaction.reply({ content: '❌ The warning system is currently disabled on this server.', flags: EPH });
            return;
        }

        const targetUser = interaction.options.getUser('user', true);
        if (targetUser.id === interaction.user.id) {
            await interaction.reply({ content: '❌ You cannot warn yourself.', flags: EPH });
            return;
        }
        
        const isWhitelisted = await whitelistSettings.isImmune(interaction.guildId!, targetUser.id, 'warn');
        if (isWhitelisted) {
            await interaction.reply({ content: '❌ This user is whitelisted and immune to warnings.', flags: EPH });
            return;
        }

        if (targetUser.bot) {
            await interaction.reply({ content: '❌ You cannot warn a bot user.', flags: EPH });
            return;
        }

        const isPrefix = interaction.constructor.name === 'PrefixInteraction';

        if (sub === 'add') {
            const reason = interaction.options.getString('reason', true);
            const warnings = await warnSettings.getWarnings(interaction.guildId!, targetUser.id);
            const warnCount = warnings.length + 1;
            const botSettings = await supabase.getBotSettings(interaction.guildId!).catch(() => null);
            const warningLogChannelId = botSettings?.moderation_log_channel_id || config.warnChannelId;
            
            const warningId = Math.random().toString(36).slice(2, 8);
            const record: WarningRecord = {
                id: warningId,
                userId: targetUser.id,
                userName: targetUser.username,
                moderatorId: interaction.user.id,
                moderatorName: interaction.user.username,
                reason: reason,
                timestamp: new Date().toISOString(),
                source: 'manual',
                category: 'manual',
            };

            await warnSettings.addWarning(interaction.guildId!, targetUser.id, record);

            // 1. Post to warn log channel (always inside guild, so we can use V2 components + separator!)
            if (warningLogChannelId) {
                const warnChannel = interaction.guild?.channels.cache.get(warningLogChannelId);
                if (warnChannel?.isTextBased()) {
                    const logCard = ComponentsV2.baseContainer(ComponentsV2.Accents.warning);
                    logCard.addTextDisplayComponents(ComponentsV2.text(
                        `# ⚠️ Member Warned\n` +
                        `› **User:** <@${targetUser.id}> (${targetUser.username})\n` +
                        `› **Moderator:** <@${interaction.user.id}>\n` +
                        `› **Warning ID:** \`${warningId}\`\n` +
                        `› **Reason:** ${reason}\n\n` +
                        `**Warnings Count:** \`${warnCount}\``
                    )).addSeparatorComponents(ComponentsV2.separator());
                    await (warnChannel as any).send({ components: [logCard], flags: V2 }).catch(() => {});
                }
            }

            // 2. DM the warned user (DMs must use EmbedBuilder to prevent component errors)
            const dmEmbed = new EmbedBuilder()
                .setColor(0x2b2d31)
                .setTitle('⚠️ Warning Notice')
                .setDescription(
                    `You have been issued a warning in **${interaction.guild?.name}**.\n\n` +
                    `**Reason:** ${reason}\n` +
                    `**Issued By:** ${interaction.user.username}\n` +
                    `────────────────────────\n` +
                    `**Total Warnings:** \`${warnCount}\``
                )
                .setTimestamp();
            await targetUser.send({ components: [ComponentsV2.embedToContainer(dmEmbed)], flags: V2 }).catch(() => {});

            const escalation = interaction.guild
                ? await enforceWarningThreshold(interaction.guild, targetUser, warnCount, reason)
                : 'none';
            const escalationText = escalation === 'none'
                ? ''
                : ` The user was **${escalation}** after reaching the moderation threshold.`;

            // 3. Reply to Moderator
            if (isPrefix) {
                const successEmbed = new EmbedBuilder()
                    .setColor(0x2b2d31)
                    .setTitle('✅ Warning Issued')
                    .setDescription(`Successfully warned <@${targetUser.id}>.\n\n**Warning ID:** \`${warningId}\` | **Total Warns:** \`${warnCount}\`\n${escalationText}`);
                await interaction.reply({ components: [ComponentsV2.embedToContainer(successEmbed)], flags: V2 });
            } else {
                await interaction.reply({
                    components: [ComponentsV2.successContainer('Warning Issued', `Warned <@${targetUser.id}> successfully (Warning ID: \`${warningId}\`, Total: \`${warnCount}\`).${escalationText}`)],
                    flags: V2 | EPH
                });
            }
        }
        else if (sub === 'list') {
            const warnings = await warnSettings.getWarnings(interaction.guildId!, targetUser.id);
            
            if (isPrefix) {
                if (warnings.length === 0) {
                    const noWarnEmbed = new EmbedBuilder()
                        .setColor(0x2b2d31)
                        .setTitle('ℹ️ No Warnings')
                        .setDescription(`<@${targetUser.id}> currently has no warnings.`);
                    await interaction.reply({ components: [ComponentsV2.embedToContainer(noWarnEmbed)], flags: V2 });
                    return;
                }

                const listEmbed = new EmbedBuilder()
                    .setColor(0x2b2d31)
                    .setTitle(`⚠️ Warnings for ${targetUser.username}`)
                    .setDescription(`**Total Active Warnings:** \`${warnings.length}\`\n\n────────────────────────`);
                warnings.forEach((w) => {
                    listEmbed.addFields({
                        name: `ID: ${w.id} | Moderator: ${w.moderatorName}`,
                        value: `› **Reason:** ${w.reason}\n› **Date:** <t:${Math.floor(new Date(w.timestamp).getTime() / 1000)}:R>`
                    });
                });
                await interaction.reply({ components: [ComponentsV2.embedToContainer(listEmbed)], flags: V2 });
            } else {
                if (warnings.length === 0) {
                    await interaction.reply({
                        components: [ComponentsV2.infoContainer('No Warnings', `<@${targetUser.id}> currently has no warnings.`)],
                        flags: V2 | EPH
                    });
                    return;
                }

                const c = ComponentsV2.baseContainer(ComponentsV2.Accents.info);
                let text = `# ⚠️ Warnings for ${targetUser.username}\n` +
                    `› **Total Warnings:** \`${warnings.length}\`\n\n`;
                warnings.forEach((w) => {
                    text += `**ID:** \`${w.id}\` | **Moderator:** <@${w.moderatorId}>\n` +
                        `› **Reason:** ${w.reason}\n` +
                        `› **Date:** <t:${Math.floor(new Date(w.timestamp).getTime() / 1000)}:R>\n\n`;
                });
                c.addTextDisplayComponents(ComponentsV2.text(text))
                 .addSeparatorComponents(ComponentsV2.separator());
                await interaction.reply({ components: [c], flags: V2 | EPH });
            }
        }
        else if (sub === 'remove') {
            const warnId = interaction.options.getString('id', true);
            const updated = await warnSettings.removeWarning(interaction.guildId!, targetUser.id, warnId);
            if (!updated) {
                await interaction.reply({ content: `❌ Warning ID \`${warnId}\` not found for <@${targetUser.id}>.`, flags: EPH });
                return;
            }

            if (isPrefix) {
                const successEmbed = new EmbedBuilder()
                    .setColor(0x2b2d31)
                    .setTitle('✅ Warning Removed')
                    .setDescription(`Removed warning ID \`${warnId}\` from <@${targetUser.id}>.\n\n**Total warnings remaining:** \`${updated.length}\``);
                await interaction.reply({ components: [ComponentsV2.embedToContainer(successEmbed)], flags: V2 });
            } else {
                await interaction.reply({
                    components: [ComponentsV2.successContainer('Warning Removed', `Removed warning ID \`${warnId}\` from <@${targetUser.id}>. (Total warnings remaining: \`${updated.length}\`)`)],
                    flags: V2 | EPH
                });
            }
        }
        else if (sub === 'reset') {
            if (!isDiscordAdmin(interaction)) {
                await interaction.reply({ content: '❌ Only administrators can reset warnings.', flags: EPH });
                return;
            }
            await warnSettings.resetWarnings(interaction.guildId!, targetUser.id);
            if (isPrefix) {
                const successEmbed = new EmbedBuilder()
                    .setColor(0x2b2d31)
                    .setTitle('✅ Warnings Cleared')
                    .setDescription(`Successfully cleared all warnings for <@${targetUser.id}>.`);
                await interaction.reply({ components: [ComponentsV2.embedToContainer(successEmbed)], flags: V2 });
            } else {
                await interaction.reply({
                    components: [ComponentsV2.successContainer('Warnings Cleared', `Successfully cleared all warnings for <@${targetUser.id}>.`)],
                    flags: V2 | EPH
                });
            }
        }
    },

    async handleButton(interaction) {
        if (!interaction.customId.startsWith('warn_wiz:')) return;
        const config = await warnSettings.get(interaction.guildId!);
        const action = interaction.customId.split(':')[1];

        if (action === 'toggle_status') {
            const updated = await warnSettings.set(interaction.guildId!, { enabled: !config.enabled });
            await interaction.update({ components: [renderWarnDashboard(updated)] });
        }
    },

    async handleSelectMenu(interaction) {
        if (interaction.customId !== 'warn_wiz:channel') return;
        const warnChannelId = interaction.values[0];
        const updated = await warnSettings.set(interaction.guildId!, { warnChannelId });
        await interaction.update({ components: [renderWarnDashboard(updated)] });
    }
};
