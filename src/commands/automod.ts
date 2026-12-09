import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ChannelSelectMenuBuilder,
    ChannelType,
    Guild,
    MessageFlags,
    ModalBuilder,
    PermissionFlagsBits,
    SlashCommandBuilder,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    TextInputBuilder,
    TextInputStyle,
} from 'discord.js';
import type { Command } from '../types/index.js';
import { ComponentsV2 } from '../embeds/componentsV2.js';
import {
    automodSettings,
    AutomodActionType,
    AutomodConfig,
    FILTER_KEYS,
    FILTER_LABELS,
    FILTER_EMOJIS,
    FilterKey,
} from '../services/automodSettings.js';
import { logger } from '../utils/logger.js';

const V2 = ComponentsV2.IS_COMPONENTS_V2;
const EPH = MessageFlags.Ephemeral;

const ACTIONS: AutomodActionType[] = ['log', 'delete', 'warn', 'timeout', 'kick', 'ban'];
const ACTION_EMOJI: Record<AutomodActionType, string> = {
    log: '📝',
    delete: '🗑️',
    warn: '⚠️',
    timeout: '⏳',
    kick: '👢',
    ban: '🔨',
};

/** The primary list field a filter exposes to the list editor. */
const LIST_FIELD: Partial<Record<FilterKey, string>> = {
    profanity: 'extraWords',
    words: 'list',
    regex: 'patterns',
    links: 'allowDomains',
};

function actionLine(key: FilterKey, cfg: AutomodConfig['filters'][FilterKey]): string {
    const action = (cfg as any).action as AutomodActionType;
    return `${(cfg as any).enabled ? '🟢' : '⚫'} ${FILTER_EMOJIS[key]} **${FILTER_LABELS[key]}** — ${ACTION_EMOJI[action]} \`${action}\``;
}

function parseList(value: string | null | undefined): string[] {
    if (!value) return [];
    return [...new Set(value.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean))];
}

function renderDashboard(config: AutomodConfig, guild: Guild): any[] {
    const active = FILTER_KEYS.filter((k) => config.filters[k].enabled).length;
    const logText = config.logChannelId ? `<#${config.logChannelId}>` : '`not set`';

    const header =
        `# 🛡️ Auto Moderation Console\n` +
        `**${guild.name}**\n\n` +
        `> **Master:** ${config.enabled ? '🟢 **ONLINE**' : '🔴 **OFFLINE**'}\n` +
        `> **Filters armed:** \`${active}/${FILTER_KEYS.length}\`\n` +
        `> **Log channel:** ${logText}\n` +
        `> **Raid mode:** ${config.raid.enabled ? '🟢 **ARMED**' : '⚫ **OFF**'} (${config.raid.joinThreshold} joins / ${config.raid.joinWindowSeconds}s)\n` +
        `> **Escalation:** ${config.escalation.warnThreshold} warnings → timeout • ${config.escalation.suspensionThreshold} suspensions → ban`;

    const filterBody = FILTER_KEYS.map((k) => actionLine(k, config.filters[k])).join('\n');

    const container = ComponentsV2.baseContainer(config.enabled ? 0x5b2acb : 0x2b2d31)
        .addTextDisplayComponents(ComponentsV2.text(header))
        .addSeparatorComponents(ComponentsV2.separator())
        .addTextDisplayComponents(ComponentsV2.text(filterBody))
        .addSeparatorComponents(ComponentsV2.separator());

    const enableMenu = new StringSelectMenuBuilder()
        .setCustomId('automod:filters')
        .setPlaceholder('Arm / disarm filters…')
        .setMinValues(0)
        .setMaxValues(FILTER_KEYS.length)
        .addOptions(
            FILTER_KEYS.map((k) =>
                new StringSelectMenuOptionBuilder()
                    .setLabel(FILTER_LABELS[k])
                    .setValue(k)
                    .setEmoji(FILTER_EMOJIS[k])
                    .setDefault(config.filters[k].enabled)
            )
        );

    const configMenu = new StringSelectMenuBuilder()
        .setCustomId('automod:configure')
        .setPlaceholder('Configure a filter…')
        .addOptions(
            FILTER_KEYS.map((k) =>
                new StringSelectMenuOptionBuilder()
                    .setLabel(FILTER_LABELS[k])
                    .setValue(k)
                    .setEmoji(FILTER_EMOJIS[k])
            )
        );

    const logSelect = new ChannelSelectMenuBuilder()
        .setCustomId('automod:log')
        .setPlaceholder('Set the moderation log channel…')
        .setChannelTypes([ChannelType.GuildText])
        .setMinValues(1)
        .setMaxValues(1);

    const row1 = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId('automod:master').setLabel(config.enabled ? 'Disable Auto Mod' : 'Enable Auto Mod').setStyle(config.enabled ? ButtonStyle.Danger : ButtonStyle.Success),
        new ButtonBuilder().setCustomId('automod:raid').setLabel(config.raid.enabled ? 'Raid Mode: ON' : 'Raid Mode: OFF').setStyle(config.raid.enabled ? ButtonStyle.Success : ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('automod:reset').setLabel('Reset All').setStyle(ButtonStyle.Secondary),
    );

    const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId('automod:thresholds').setLabel('Escalation').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('automod:raidcfg').setLabel('Raid Settings').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('automod:exempt').setLabel('Exemptions').setStyle(ButtonStyle.Secondary),
    );

    return [
        container,
        new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(enableMenu),
        new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(configMenu),
        new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(logSelect),
        row1,
        row2,
    ];
}

function renderFilterView(config: AutomodConfig, key: FilterKey): any[] {
    const cfg: any = config.filters[key];
    const detailLines: string[] = [`# ${FILTER_EMOJIS[key]} ${FILTER_LABELS[key]}`];
    detailLines.push(`> **Enabled:** ${cfg.enabled ? '🟢 yes' : '⚫ no'}`);
    detailLines.push(`> **Action:** ${ACTION_EMOJI[cfg.action as AutomodActionType]} \`${cfg.action}\``);
    if (typeof cfg.timeoutMs === 'number') detailLines.push(`> **Timeout:** \`${Math.round(cfg.timeoutMs / 60000)} min\``);
    if (Array.isArray(cfg.extraWords)) detailLines.push(`> **Extra words:** \`${cfg.extraWords.length}\``);
    if (Array.isArray(cfg.allowWords)) detailLines.push(`> **Allowed words:** \`${cfg.allowWords.length}\``);
    if (Array.isArray(cfg.list)) detailLines.push(`> **Blocked words:** \`${cfg.list.length}\``);
    if (Array.isArray(cfg.patterns)) detailLines.push(`> **Patterns:** \`${cfg.patterns.length}\``);
    if (Array.isArray(cfg.allowDomains)) detailLines.push(`> **Allowed domains:** \`${cfg.allowDomains.length}\``);
    if (typeof cfg.max === 'number') detailLines.push(`> **Max:** \`${cfg.max}\``);
    if (typeof cfg.messages === 'number') detailLines.push(`> **Rate:** \`${cfg.messages} msgs / ${cfg.seconds}s\``);
    if (typeof cfg.count === 'number') detailLines.push(`> **Duplicate count:** \`${cfg.count} / ${cfg.seconds}s\``);
    if (typeof cfg.percent === 'number') detailLines.push(`> **Caps:** \`${cfg.percent}% (min ${cfg.minLength} chars)\``);
    if (key === 'links') detailLines.push(`> **Block all links:** \`${cfg.blockAll}\` • **Block invites:** \`${cfg.blockInvites}\``);

    const container = ComponentsV2.baseContainer(0x5b2acb).addTextDisplayComponents(ComponentsV2.text(detailLines.join('\n')));

    const actionMenu = new StringSelectMenuBuilder()
        .setCustomId(`automod:action:${key}`)
        .setPlaceholder('Choose the action for this filter…')
        .addOptions(
            ACTIONS.map((a) =>
                new StringSelectMenuOptionBuilder()
                    .setLabel(a.toUpperCase())
                    .setValue(a)
                    .setEmoji(ACTION_EMOJI[a])
                    .setDefault(cfg.action === a)
            )
        );

    const rows: any[] = [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(actionMenu)];

    const buttons: ButtonBuilder[] = [];
    if (LIST_FIELD[key]) buttons.push(new ButtonBuilder().setCustomId(`automod:list:${key}`).setLabel('Edit List').setStyle(ButtonStyle.Secondary));
    if (key === 'profanity') buttons.push(new ButtonBuilder().setCustomId('automod:allowlist').setLabel('Edit Allow-list').setStyle(ButtonStyle.Secondary));
    if (key === 'links') buttons.push(new ButtonBuilder().setCustomId('automod:linkmode').setLabel('Link Mode…').setStyle(ButtonStyle.Secondary));
    buttons.push(new ButtonBuilder().setCustomId(`automod:timeout:${key}`).setLabel('Timeout Length').setStyle(ButtonStyle.Secondary));
    buttons.push(new ButtonBuilder().setCustomId('automod:dash').setLabel('Back').setStyle(ButtonStyle.Primary));
    rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons.slice(0, 5)));

    return [container, ...rows];
}

async function refreshPanel(interaction: any, config: AutomodConfig, filterView?: FilterKey): Promise<void> {
    const parts = filterView ? renderFilterView(config, filterView) : renderDashboard(config, interaction.guild);
    const payload = { components: parts, flags: EPH | V2 };
    try {
        if (interaction.isModalSubmit?.()) await interaction.update(payload);
        else await interaction.update(payload);
    } catch {
        await interaction.reply(payload).catch(() => undefined);
    }
}

export const automodCommand: Command = {
    data: new SlashCommandBuilder()
        .setName('automod')
        .setDescription('Configure Victus Cloud Auto Moderation (administrators only)')
        .setDMPermission(false)
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    async execute(interaction) {
        if (!interaction.guild) {
            await interaction.reply({ content: 'This command can only be used in a server.', flags: EPH });
            return;
        }
        await interaction.deferReply({ flags: EPH });
        const config = await automodSettings.get(interaction.guild.id);
        await interaction.editReply({ components: renderDashboard(config, interaction.guild), flags: V2 });
    },

    async handleSelectMenu(interaction) {
        if (!interaction.guild || !interaction.customId.startsWith('automod:')) return;
        const guildId = interaction.guild.id;

        if (interaction.customId === 'automod:configure') {
            const key = interaction.values[0] as FilterKey;
            const config = await automodSettings.get(guildId);
            await refreshPanel(interaction, config, key);
            return;
        }

        if (interaction.customId === 'automod:filters') {
            const config = await automodSettings.get(guildId);
            const selected = new Set(interaction.values);
            const filters = { ...config.filters } as AutomodConfig['filters'];
            for (const key of FILTER_KEYS) {
                (filters[key] as any) = { ...filters[key], enabled: selected.has(key) };
            }
            const updated = await automodSettings.set(guildId, { filters });
            await refreshPanel(interaction, updated);
            return;
        }

        if (interaction.customId === 'automod:log') {
            const updated = await automodSettings.set(guildId, { logChannelId: interaction.values[0] });
            await refreshPanel(interaction, updated);
            return;
        }

        if (interaction.customId.startsWith('automod:action:')) {
            const key = interaction.customId.split(':')[2] as FilterKey;
            const updated = await automodSettings.setFilter(guildId, key, { action: interaction.values[0] as AutomodActionType });
            await refreshPanel(interaction, updated, key);
            return;
        }
    },

    async handleButton(interaction) {
        if (!interaction.guild || !interaction.customId.startsWith('automod:')) return;
        const guildId = interaction.guild.id;
        const id = interaction.customId;

        if (id === 'automod:dash') {
            const config = await automodSettings.get(guildId);
            await refreshPanel(interaction, config);
            return;
        }

        if (id === 'automod:master') {
            const config = await automodSettings.get(guildId);
            const updated = await automodSettings.set(guildId, { enabled: !config.enabled });
            await refreshPanel(interaction, updated);
            return;
        }

        if (id === 'automod:raid') {
            const config = await automodSettings.get(guildId);
            const updated = await automodSettings.set(guildId, { raid: { ...config.raid, enabled: !config.raid.enabled } });
            await refreshPanel(interaction, updated);
            return;
        }

        if (id === 'automod:reset') {
            const updated = await automodSettings.reset(guildId);
            await refreshPanel(interaction, updated);
            return;
        }

        if (id === 'automod:thresholds') {
            const config = await automodSettings.get(guildId);
            await interaction.showModal(
                new ModalBuilder()
                    .setCustomId('automod:modal:thresholds')
                    .setTitle('Escalation Ladder')
                    .addComponents(
                        new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId('warn').setLabel('Warnings before timeout').setStyle(TextInputStyle.Short).setValue(String(config.escalation.warnThreshold)).setRequired(true)),
                        new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId('susp').setLabel('Timeouts before ban').setStyle(TextInputStyle.Short).setValue(String(config.escalation.suspensionThreshold)).setRequired(true)),
                        new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId('timeout').setLabel('Default timeout (minutes)').setStyle(TextInputStyle.Short).setValue(String(Math.round(config.escalation.defaultTimeoutMs / 60000))).setRequired(true)),
                        new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId('window').setLabel('Warning window (hours)').setStyle(TextInputStyle.Short).setValue(String(Math.round(config.escalation.windowMs / 3600000))).setRequired(true)),
                    )
            );
            return;
        }

        if (id === 'automod:raidcfg') {
            const config = await automodSettings.get(guildId);
            await interaction.showModal(
                new ModalBuilder()
                    .setCustomId('automod:modal:raid')
                    .setTitle('Raid Mode')
                    .addComponents(
                        new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId('joins').setLabel('Joins to trigger').setStyle(TextInputStyle.Short).setValue(String(config.raid.joinThreshold)).setRequired(true)),
                        new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId('window').setLabel('Window (seconds)').setStyle(TextInputStyle.Short).setValue(String(config.raid.joinWindowSeconds)).setRequired(true)),
                        new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId('lockdown').setLabel('Lockdown (minutes)').setStyle(TextInputStyle.Short).setValue(String(config.raid.lockdownMinutes)).setRequired(true)),
                        new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId('minage').setLabel('Min account age (days, 0=off)').setStyle(TextInputStyle.Short).setValue(String(config.raid.minAccountAgeDays)).setRequired(true)),
                        new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId('action').setLabel('Action: timeout / kick / ban').setStyle(TextInputStyle.Short).setValue(config.raid.action).setRequired(true)),
                    )
            );
            return;
        }

        if (id === 'automod:exempt') {
            const config = await automodSettings.get(guildId);
            await interaction.showModal(
                new ModalBuilder()
                    .setCustomId('automod:modal:exempt')
                    .setTitle('Exemptions')
                    .addComponents(
                        new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId('channels').setLabel('Exempt channel IDs (comma separated)').setStyle(TextInputStyle.Paragraph).setValue(config.exemptChannels.join(', ')).setRequired(false)),
                        new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId('roles').setLabel('Exempt role IDs (comma separated)').setStyle(TextInputStyle.Paragraph).setValue(config.exemptRoles.join(', ')).setRequired(false)),
                        new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId('users').setLabel('Exempt user IDs (comma separated)').setStyle(TextInputStyle.Paragraph).setValue(config.exemptUsers.join(', ')).setRequired(false)),
                    )
            );
            return;
        }

        if (id.startsWith('automod:list:')) {
            const key = id.split(':')[2] as FilterKey;
            const field = LIST_FIELD[key];
            const config = await automodSettings.get(guildId);
            const current = field ? ((config.filters[key] as any)[field] as string[]) : [];
            await interaction.showModal(
                new ModalBuilder()
                    .setCustomId(`automod:modal:list:${key}`)
                    .setTitle(`Edit list: ${FILTER_LABELS[key]}`.slice(0, 45))
                    .addComponents(
                        new ActionRowBuilder<TextInputBuilder>().addComponents(
                            new TextInputBuilder()
                                .setCustomId('values')
                                .setLabel('One per line or comma separated')
                                .setStyle(TextInputStyle.Paragraph)
                                .setValue(current.join('\n').slice(0, 4000))
                                .setRequired(false)
                        )
                    )
            );
            return;
        }

        if (id === 'automod:allowlist') {
            const config = await automodSettings.get(guildId);
            await interaction.showModal(
                new ModalBuilder()
                    .setCustomId('automod:modal:allowlist')
                    .setTitle('Profanity allow-list')
                    .addComponents(
                        new ActionRowBuilder<TextInputBuilder>().addComponents(
                            new TextInputBuilder().setCustomId('values').setLabel('Words that will never be filtered').setStyle(TextInputStyle.Paragraph).setValue(config.filters.profanity.allowWords.join('\n').slice(0, 4000)).setRequired(false)
                        )
                    )
            );
            return;
        }

        if (id.startsWith('automod:timeout:')) {
            const key = id.split(':')[2] as FilterKey;
            const config = await automodSettings.get(guildId);
            const current = (config.filters[key] as any).timeoutMs ?? config.escalation.defaultTimeoutMs;
            await interaction.showModal(
                new ModalBuilder()
                    .setCustomId(`automod:modal:timeout:${key}`)
                    .setTitle(`Timeout length: ${FILTER_LABELS[key]}`.slice(0, 45))
                    .addComponents(
                        new ActionRowBuilder<TextInputBuilder>().addComponents(
                            new TextInputBuilder().setCustomId('minutes').setLabel('Timeout length (minutes)').setStyle(TextInputStyle.Short).setValue(String(Math.round(current / 60000))).setRequired(true)
                        )
                    )
            );
            return;
        }

        if (id === 'automod:linkmode') {
            const config = await automodSettings.get(guildId);
            const l = config.filters.links;
            const updated = await automodSettings.setFilter(guildId, 'links', { blockAll: !l.blockAll, blockInvites: !l.blockInvites });
            await refreshPanel(interaction, updated, 'links');
            return;
        }
    },

    async handleModal(interaction) {
        if (!interaction.guild || !interaction.customId.startsWith('automod:modal:')) return;
        const guildId = interaction.guild.id;
        const id = interaction.customId;

        try {
            if (id === 'automod:modal:thresholds') {
                const warn = Math.max(1, parseInt(interaction.fields.getTextInputValue('warn'), 10) || 3);
                const susp = Math.max(1, parseInt(interaction.fields.getTextInputValue('susp'), 10) || 3);
                const timeoutMin = Math.max(1, parseInt(interaction.fields.getTextInputValue('timeout'), 10) || 1440);
                const windowHours = Math.max(1, parseInt(interaction.fields.getTextInputValue('window'), 10) || 168);
                const updated = await automodSettings.set(guildId, {
                    escalation: { warnThreshold: warn, suspensionThreshold: susp, defaultTimeoutMs: timeoutMin * 60000, windowMs: windowHours * 3600000 },
                });
                await refreshPanel(interaction, updated);
                return;
            }

            if (id === 'automod:modal:raid') {
                const actionRaw = interaction.fields.getTextInputValue('action').trim().toLowerCase();
                const action = (['timeout', 'kick', 'ban'].includes(actionRaw) ? actionRaw : 'timeout') as 'timeout' | 'kick' | 'ban';
                const updated = await automodSettings.set(guildId, {
                    raid: {
                        enabled: true,
                        joinThreshold: Math.max(2, parseInt(interaction.fields.getTextInputValue('joins'), 10) || 10),
                        joinWindowSeconds: Math.max(5, parseInt(interaction.fields.getTextInputValue('window'), 10) || 20),
                        lockdownMinutes: Math.max(1, parseInt(interaction.fields.getTextInputValue('lockdown'), 10) || 15),
                        minAccountAgeDays: Math.max(0, parseInt(interaction.fields.getTextInputValue('minage'), 10) || 0),
                        action,
                    },
                });
                await refreshPanel(interaction, updated);
                return;
            }

            if (id === 'automod:modal:exempt') {
                const updated = await automodSettings.set(guildId, {
                    exemptChannels: parseList(interaction.fields.getTextInputValue('channels')),
                    exemptRoles: parseList(interaction.fields.getTextInputValue('roles')),
                    exemptUsers: parseList(interaction.fields.getTextInputValue('users')),
                });
                await refreshPanel(interaction, updated);
                return;
            }

            if (id === 'automod:modal:allowlist') {
                const updated = await automodSettings.setFilter(guildId, 'profanity', { allowWords: parseList(interaction.fields.getTextInputValue('values')) });
                await refreshPanel(interaction, updated, 'profanity');
                return;
            }

            if (id.startsWith('automod:modal:list:')) {
                const key = id.split(':')[3] as FilterKey;
                const field = LIST_FIELD[key];
                if (field) {
                    const updated = await automodSettings.setFilter(guildId, key, { [field]: parseList(interaction.fields.getTextInputValue('values')) });
                    await refreshPanel(interaction, updated, key);
                }
                return;
            }

            if (id.startsWith('automod:modal:timeout:')) {
                const key = id.split(':')[3] as FilterKey;
                const minutes = Math.max(1, parseInt(interaction.fields.getTextInputValue('minutes'), 10) || 10);
                const updated = await automodSettings.setFilter(guildId, key, { timeoutMs: minutes * 60000 });
                await refreshPanel(interaction, updated, key);
                return;
            }
        } catch (error) {
            logger.error('[AutoMod] Modal handling failed:', error);
            await interaction.reply({ content: '❌ Could not save that setting. Check the values and try again.', flags: EPH }).catch(() => undefined);
        }
    },
};

export default automodCommand;
