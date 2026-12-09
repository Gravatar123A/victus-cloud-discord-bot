import { verifyStaffOrAdmin } from '../utils/staffAuth.js';
import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonInteraction,
    ButtonStyle,
    ChatInputCommandInteraction,
    EmbedBuilder,
    MessageFlags,
    PermissionFlagsBits,
    SlashCommandBuilder,
} from 'discord.js';
import type { Command } from '../types/index.js';
import { config } from '../config.js';
import { supabase } from '../services/supabase.js';
import { ComponentsV2 } from '../embeds/componentsV2.js';
import { logger } from '../utils/logger.js';

// Pastel / Ice Aesthetic Palette
const ICE_PALETTE = {
    frost: 0x7dd3fc,      // Soft Sky / Ice Blue
    glacier: 0x38bdf8,    // Vivid Ice
    deepGlacier: 0x0284c7, // Accent Blue
    unauthorized: 0xf87171, // Soft Pastel Red
};

const REFRESH_CUSTOM_ID = 'ping_admin:refresh';

interface StaffTierAuth {
    authorized: boolean;
    tierName?: string;
}

/**
 * Format raw seconds into a clean human-readable uptime string
 */
function formatUptime(seconds: number): string {
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);

    const segments: string[] = [];
    if (days > 0) segments.push(`${days}d`);
    if (hours > 0) segments.push(`${hours}h`);
    if (minutes > 0) segments.push(`${minutes}m`);
    segments.push(`${secs}s`);

    return segments.join(' ');
}

/**
 * Convert bytes to a formatted megabytes string
 */
function toMB(bytes: number): string {
    return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

/**
 * Authorize the invoking user using the bot's tiered permission architecture:
 * 1. Super Owner: Bot Application Owner / Team Member or Support Guild Owner
 * 2. Added Owners: Support Guild Administrators, Supabase platform admins, or ticket_admin roles
 * 3. Junior Admins: ticket_staff roles or Antigravity staff roles
 */
async function verifyTieredPermissions(interaction: ChatInputCommandInteraction | ButtonInteraction): Promise<StaffTierAuth> {
    return verifyStaffOrAdmin(interaction.user, interaction.client);
}

function buildRefreshRow(): ActionRowBuilder<ButtonBuilder> {
    return new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
            .setCustomId(REFRESH_CUSTOM_ID)
            .setLabel('Refresh Diagnostics')
            .setStyle(ButtonStyle.Secondary)
    );
}

function createDiagnosticsEmbed(
    tierName: string,
    wsDisplay: string,
    apiLatency: number,
    formattedUptime: string,
    restartTimestamp: number,
    rssFormatted: string,
    heapUsedFormatted: string,
    heapTotalFormatted: string,
    guildCount: number,
    memberCount: number,
    shardInfo: string,
    isRefreshed = false
): EmbedBuilder {
    const nodeVersion = process.version;
    const platformArch = `${process.platform} (${process.arch})`;

    return new EmbedBuilder()
        .setColor(ICE_PALETTE.glacier)
        .setAuthor({
            name: `${config.branding.name} • Admin Diagnostic Suite`,
            iconURL: config.branding.logo,
        })
        .setTitle('❄️ Core System Telemetry')
        .setDescription(
            `-# Operational state verified • Access granted to **${tierName}**\n\n` +
            `### 🏓 Latency & Network\n` +
            `> **WebSocket Ping:** \`${wsDisplay}\`\n` +
            `> **Round-Trip API:** \`${apiLatency}ms\`\n` +
            `> **Shard Context:** \`${shardInfo}\`\n\n` +
            `### ⏱️ Runtime & Lifecycle\n` +
            `> **Process Uptime:** \`${formattedUptime}\`\n` +
            `> **Last Restart:** <t:${restartTimestamp}:F> (<t:${restartTimestamp}:R>)\n` +
            `> **Runtime Engine:** \`Node.js ${nodeVersion}\` on \`${platformArch}\`\n\n` +
            `### 💾 Memory & Resources\n` +
            `> **Heap Allocated:** \`${heapUsedFormatted}\` / \`${heapTotalFormatted}\`\n` +
            `> **Resident Set (RSS):** \`${rssFormatted}\`\n\n` +
            `### 🌐 Guilds & Reach\n` +
            `> **Total Servers:** \`${guildCount.toLocaleString()}\`\n` +
            `> **Cached / Tracked Users:** \`${memberCount.toLocaleString()}\`` +
            (isRefreshed ? `\n\n-# ↻ Last refreshed <t:${Math.floor(Date.now() / 1000)}:R>` : '')
        )
        .setFooter({
            text: `Victus Cloud Security • ${tierName}`,
            iconURL: config.branding.logo,
        })
        .setTimestamp();
}

export const pingAdminCommand: Command = {
    data: new SlashCommandBuilder()
        .setName('ping-admin')
        .setDescription('Extended bot diagnostics and performance metrics (Staff DM-only)')
        .setDMPermission(true),

    cooldown: 5,

    async execute(interaction: ChatInputCommandInteraction) {
        // 1. DM-only check
        if (interaction.guildId !== null) {
            await interaction.reply({
                content: '🔒 **Direct Messages Only**: `/ping-admin` contains internal diagnostics and can only be used in DMs with the bot.',
                flags: MessageFlags.Ephemeral,
            });
            return;
        }

        // 2. Tiered Permission Check (Super Owner / Added Owners / Junior Admins)
        const auth = await verifyTieredPermissions(interaction);
        if (!auth.authorized) {
            await interaction.reply({
                content: '⛔ **Not Authorized**: You do not have permission to access staff diagnostics. This incident has been logged.',
                flags: MessageFlags.Ephemeral,
            });
            return;
        }

        // 3. Extended Diagnostics Measurement
        try {
            // Initial placeholder message to measure round-trip latency
            const initialEmbed = new EmbedBuilder()
                .setColor(ICE_PALETTE.frost)
                .setDescription('❄️ *Gathering kernel telemetry & process diagnostics...*');

            const sent = await interaction.reply({
                components: [ComponentsV2.embedToContainer(initialEmbed)],
                flags: ComponentsV2.IS_COMPONENTS_V2,
                fetchReply: true,
            });

            // WebSocket Latency
            const wsPing = interaction.client.ws.ping;
            const wsDisplay = wsPing < 0 ? 'Connecting...' : `${wsPing}ms`;

            // Round-Trip Latency
            const apiLatency = Math.max(0, sent.createdTimestamp - interaction.createdTimestamp);

            // Bot Uptime & Restart calculation
            const uptimeSeconds = process.uptime();
            const formattedUptime = formatUptime(uptimeSeconds);
            const restartTimestamp = Math.floor((Date.now() - uptimeSeconds * 1000) / 1000);

            // Memory Usage
            const memory = process.memoryUsage();
            const rssFormatted = toMB(memory.rss);
            const heapUsedFormatted = toMB(memory.heapUsed);
            const heapTotalFormatted = toMB(memory.heapTotal);

            // Guilds & Members Count
            const guildCount = interaction.client.guilds.cache.size;
            const memberCount = interaction.client.guilds.cache.reduce(
                (total, guild) => total + (guild.memberCount || 0),
                0
            );

            // Sharding Details
            const shard = interaction.client.shard;
            const shardInfo = shard
                ? `Shard #${shard.ids.join(', ')} of ${shard.count}`
                : 'Standalone process (Unsharded)';

            // Construct Extended Diagnostics Embed with Pastel/Ice Theme
            const diagnosticsEmbed = createDiagnosticsEmbed(
                auth.tierName || 'Staff Member',
                wsDisplay,
                apiLatency,
                formattedUptime,
                restartTimestamp,
                rssFormatted,
                heapUsedFormatted,
                heapTotalFormatted,
                guildCount,
                memberCount,
                shardInfo
            );

            await interaction.editReply({
                components: [ComponentsV2.embedToContainer(diagnosticsEmbed), buildRefreshRow()],
                flags: ComponentsV2.IS_COMPONENTS_V2,
            });
        } catch (error) {
            logger.error('[PingAdmin] Error generating diagnostic report:', error);
            const errEmbed = new EmbedBuilder()
                .setColor(ICE_PALETTE.unauthorized)
                .setTitle('❌ Diagnostic Collection Failed')
                .setDescription('An unexpected error occurred while compiling system telemetry.');

            await interaction.editReply({ components: [ComponentsV2.embedToContainer(errEmbed)], flags: ComponentsV2.IS_COMPONENTS_V2 }).catch(() => {});
        }
    },

    async handleButton(interaction: ButtonInteraction) {
        if (interaction.customId !== REFRESH_CUSTOM_ID) return;

        try {
            // Verify permission again on button interaction
            const auth = await verifyTieredPermissions(interaction);
            if (!auth.authorized) {
                await interaction.reply({
                    content: '⛔ **Not Authorized**: You do not have permission to refresh staff diagnostics.',
                    flags: MessageFlags.Ephemeral,
                });
                return;
            }

            const start = Date.now();
            await interaction.deferUpdate();

            const wsPing = interaction.client.ws.ping;
            const wsDisplay = wsPing < 0 ? 'Connecting...' : `${wsPing}ms`;
            const apiLatency = Math.max(0, Date.now() - start);

            const uptimeSeconds = process.uptime();
            const formattedUptime = formatUptime(uptimeSeconds);
            const restartTimestamp = Math.floor((Date.now() - uptimeSeconds * 1000) / 1000);

            const memory = process.memoryUsage();
            const rssFormatted = toMB(memory.rss);
            const heapUsedFormatted = toMB(memory.heapUsed);
            const heapTotalFormatted = toMB(memory.heapTotal);

            const guildCount = interaction.client.guilds.cache.size;
            const memberCount = interaction.client.guilds.cache.reduce(
                (total, guild) => total + (guild.memberCount || 0),
                0
            );

            const shard = interaction.client.shard;
            const shardInfo = shard
                ? `Shard #${shard.ids.join(', ')} of ${shard.count}`
                : 'Standalone process (Unsharded)';

            const diagnosticsEmbed = createDiagnosticsEmbed(
                auth.tierName || 'Staff Member',
                wsDisplay,
                apiLatency,
                formattedUptime,
                restartTimestamp,
                rssFormatted,
                heapUsedFormatted,
                heapTotalFormatted,
                guildCount,
                memberCount,
                shardInfo,
                true
            );

            await interaction.editReply({
                components: [ComponentsV2.embedToContainer(diagnosticsEmbed), buildRefreshRow()],
                flags: ComponentsV2.IS_COMPONENTS_V2,
            });
        } catch (error) {
            logger.error('[PingAdmin] Error handling refresh button:', error);
        }
    },
};
