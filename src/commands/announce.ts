/**
 * Victus Cloud — Announcement System Command
 * Admin-only channel announcements
 */

import {
    SlashCommandBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    ContainerBuilder,
    MessageFlags,
} from 'discord.js';
import type { Command } from '../types/index.js';
import { supabase } from '../services/supabase.js';
import { ComponentsV2 } from '../embeds/componentsV2.js';
import { requireAdmin } from '../middleware/requireLinked.js';
import { logger } from '../utils/logger.js';

// Custom IDs
const CUSTOM_IDS = {
    CREATE_MODAL: 'announce_create_modal',
    TYPE_SELECT: 'announce_type_select',
    CONFIRM_SEND: 'announce_confirm_send',
    CANCEL: 'announce_cancel',
    PREVIEW: 'announce_preview',
} as const;

// Pending announcements (in-memory)
const pendingAnnouncements = new Map<string, {
    title: string;
    content: string;
    type: 'info' | 'warning' | 'success' | 'error';
}>();

export const announceCommand: Command = {
    data: new SlashCommandBuilder()
        .setName('announce')
        .setDescription('Send announcements (Admin only)')
        .addSubcommand(sub =>
            sub
                .setName('create')
                .setDescription('Create a new announcement')
        )
        .addSubcommand(sub =>
            sub
                .setName('history')
                .setDescription('View recent announcements')
        ),

    adminOnly: true,
    cooldown: 10,

    async execute(interaction) {
        const isAdmin = await requireAdmin(interaction);
        if (!isAdmin) return;

        const subcommand = interaction.options.getSubcommand();

        try {
            switch (subcommand) {
                case 'create':
                    await handleCreate(interaction);
                    break;
                case 'history':
                    await handleHistory(interaction);
                    break;
            }
        } catch (error) {
            logger.error('Announce command error:', error);
            const container = ComponentsV2.errorContainer(
                'Error',
                'Failed to process announcement command.'
            );
            if (interaction.deferred || interaction.replied) {
                await interaction.editReply({
                    components: [container],
                    flags: ComponentsV2.IS_COMPONENTS_V2,
                });
            } else {
                await interaction.reply({
                    components: [container],
                    flags: ComponentsV2.IS_COMPONENTS_V2 | MessageFlags.Ephemeral,
                });
            }
        }
    },

    async handleButton(interaction) {
        if (!await requireAdmin(interaction)) return;
        const customId = interaction.customId;

        try {
            if (customId === CUSTOM_IDS.CONFIRM_SEND) {
                await handleConfirmSend(interaction);
                return;
            }

            if (customId === CUSTOM_IDS.CANCEL) {
                pendingAnnouncements.delete(interaction.user.id);
                const container = ComponentsV2.infoContainer(
                    'Cancelled',
                    'Announcement has been cancelled.'
                );
                await interaction.update({
                    components: [container],
                });
                return;
            }

        } catch (error) {
            logger.error('Button handler error:', error);
        }
    },

    async handleSelectMenu(interaction) {
        if (!await requireAdmin(interaction)) return;
        const customId = interaction.customId;

        try {
            if (customId === CUSTOM_IDS.TYPE_SELECT) {
                const pending = pendingAnnouncements.get(interaction.user.id) || {} as any;
                pending.type = interaction.values[0] as any;
                pendingAnnouncements.set(interaction.user.id, pending);
                await showPreview(interaction);
                return;
            }

        } catch (error) {
            logger.error('Select menu handler error:', error);
        }
    },

    async handleModal(interaction) {
        if (!await requireAdmin(interaction)) return;
        const customId = interaction.customId;

        try {
            if (customId === CUSTOM_IDS.CREATE_MODAL) {
                await handleModalSubmit(interaction);
                return;
            }
        } catch (error) {
            logger.error('Modal handler error:', error);
        }
    },
};

// ============================================
// Command Handlers
// ============================================

async function handleCreate(interaction: any) {
    const modal = new ModalBuilder()
        .setCustomId(CUSTOM_IDS.CREATE_MODAL)
        .setTitle('Create Announcement');

    const titleInput = new TextInputBuilder()
        .setCustomId('title')
        .setLabel('Announcement Title')
        .setStyle(TextInputStyle.Short)
        .setPlaceholder('e.g., Server Maintenance Notice')
        .setRequired(true)
        .setMaxLength(100);

    const contentInput = new TextInputBuilder()
        .setCustomId('content')
        .setLabel('Announcement Content')
        .setStyle(TextInputStyle.Paragraph)
        .setPlaceholder('The full announcement message...')
        .setRequired(true)
        .setMaxLength(2000);

    modal.addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(titleInput),
        new ActionRowBuilder<TextInputBuilder>().addComponents(contentInput)
    );

    await interaction.showModal(modal);
}

async function handleModalSubmit(interaction: any) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral | ComponentsV2.IS_COMPONENTS_V2 });

    const title = interaction.fields.getTextInputValue('title');
    const content = interaction.fields.getTextInputValue('content');

    pendingAnnouncements.set(interaction.user.id, {
        title,
        content,
        type: 'info',
    });

    // Show type selection
    const container = new ContainerBuilder()
        .setAccentColor(ComponentsV2.Accents.info)
        .addTextDisplayComponents(
            ComponentsV2.text(
                `# 📢 Create Announcement\n\n` +
                `**Title:** ${title}\n\n` +
                `Select the announcement type:\n` +
                `━━━━━━━━━━━━━━━━━━`
            )
        );

    const typeSelect = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId(CUSTOM_IDS.TYPE_SELECT)
            .setPlaceholder('Select type...')
            .addOptions(
                new StringSelectMenuOptionBuilder().setLabel('Info').setValue('info').setEmoji('ℹ️').setDescription('General information'),
                new StringSelectMenuOptionBuilder().setLabel('Warning').setValue('warning').setEmoji('⚠️').setDescription('Warning notice'),
                new StringSelectMenuOptionBuilder().setLabel('Success').setValue('success').setEmoji('✅').setDescription('Positive news'),
                new StringSelectMenuOptionBuilder().setLabel('Error').setValue('error').setEmoji('❌').setDescription('Critical alert')
            )
    );

    const cancelButton = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
            .setCustomId(CUSTOM_IDS.CANCEL)
            .setLabel('Cancel')
            .setStyle(ButtonStyle.Secondary)
            .setEmoji('❌')
    );

    container.addActionRowComponents(typeSelect);
    container.addActionRowComponents(cancelButton);

    await interaction.editReply({
        components: [container],
        flags: ComponentsV2.IS_COMPONENTS_V2,
    });
}

async function showPreview(interaction: any) {
    const pending = pendingAnnouncements.get(interaction.user.id)!;

    const container = new ContainerBuilder()
        .setAccentColor(getTypeAccent(pending.type))
        .addTextDisplayComponents(
            ComponentsV2.text(
                `# 📢 Announcement Preview\n\n` +
                `Review your announcement before sending.\n\n` +
                `━━━━━━━━━━━━━━━━━━\n` +
                `### ${getTypeEmoji(pending.type)} ${pending.title}\n\n` +
                `${pending.content.substring(0, 500)}${pending.content.length > 500 ? '...' : ''}\n` +
                `━━━━━━━━━━━━━━━━━━\n\n` +
                `**Channel:** <#${interaction.channelId}>`
            )
        );

    const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
            .setCustomId(CUSTOM_IDS.CONFIRM_SEND)
            .setLabel('Send Announcement')
            .setStyle(ButtonStyle.Success)
            .setEmoji('📤'),
        new ButtonBuilder()
            .setCustomId(CUSTOM_IDS.CANCEL)
            .setLabel('Cancel')
            .setStyle(ButtonStyle.Danger)
            .setEmoji('❌')
    );

    container.addActionRowComponents(buttons);

    await interaction.update({
        components: [container],
    });
}

async function handleConfirmSend(interaction: any) {
    const pending = pendingAnnouncements.get(interaction.user.id);
    if (!pending) {
        const container = ComponentsV2.errorContainer(
            'Session Expired',
            'Please start the announcement creation again.'
        );
        await interaction.update({
            components: [container],
        });
        return;
    }

    await interaction.deferUpdate();

    // Save announcement to database
    const announcement = await supabase.createDiscordAnnouncement({
        guild_id: interaction.guildId!,
        title: pending.title,
        content: pending.content,
        type: pending.type,
        target: 'channel',
        channel_id: interaction.channelId,
        created_by: interaction.user.id,
        created_by_name: interaction.user.tag,
    });

    if (!announcement) {
        const container = ComponentsV2.errorContainer(
            'Error',
            'Failed to save announcement. Please try again.'
        );
        await interaction.editReply({
            components: [container],
            flags: ComponentsV2.IS_COMPONENTS_V2,
        });
        return;
    }

    // Update status to sending
    await supabase.updateDiscordAnnouncement(announcement.id, { status: 'sending' });

    // Create announcement embed for channel
    const announcementEmbed = createAnnouncementEmbed(pending);

    try {
        await interaction.channel.send({
            components: [announcementEmbed],
            flags: ComponentsV2.IS_COMPONENTS_V2,
            allowedMentions: { parse: [] },
        });
        await supabase.updateDiscordAnnouncement(announcement.id, { status: 'completed', sent_count: 1 });
    } catch (error) {
        await supabase.updateDiscordAnnouncement(announcement.id, { status: 'cancelled', failed_count: 1 });
        throw error;
    }

    // Clean up
    pendingAnnouncements.delete(interaction.user.id);

    const container = ComponentsV2.successContainer(
        'Announcement Sent!',
        'Your announcement was sent to this channel.'
    );

    await interaction.editReply({
        components: [container],
        flags: ComponentsV2.IS_COMPONENTS_V2,
    });

    logger.info(`Announcement created by ${interaction.user.tag}: ${pending.title}`);
}

async function handleHistory(interaction: any) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral | ComponentsV2.IS_COMPONENTS_V2 });

    const announcements = await supabase.getGuildAnnouncements(interaction.guildId!, 10);

    if (announcements.length === 0) {
        const container = ComponentsV2.infoContainer(
            'No Announcements',
            'No announcements have been sent yet.'
        );
        await interaction.editReply({
            components: [container],
            flags: ComponentsV2.IS_COMPONENTS_V2,
        });
        return;
    }

    const list = announcements.map((a, i) => {
        const statusMap: Record<string, string> = {
            draft: '📝',
            scheduled: '⏰',
            sending: '📤',
            completed: '✅',
            cancelled: '❌',
        };
        const statusEmoji = statusMap[a.status as string] || '❓';

        return `**${i + 1}.** ${statusEmoji} ${a.title}\n` +
            `-# ${a.status} | Sent: ${a.sent_count} | Failed: ${a.failed_count} | ${new Date(a.created_at).toLocaleDateString()}`;
    }).join('\n\n');

    const container = new ContainerBuilder()
        .setAccentColor(ComponentsV2.Accents.info)
        .addTextDisplayComponents(
            ComponentsV2.text(
                `# 📋 Announcement History\n\n` +
                `━━━━━━━━━━━━━━━━━━\n` +
                `${list}\n` +
                `━━━━━━━━━━━━━━━━━━`
            )
        );

    await interaction.editReply({
        components: [container],
        flags: ComponentsV2.IS_COMPONENTS_V2,
    });
}

function createAnnouncementEmbed(pending: any): ContainerBuilder {
    return new ContainerBuilder()
        .setAccentColor(getTypeAccent(pending.type))
        .addTextDisplayComponents(
            ComponentsV2.text(
                `# ${getTypeEmoji(pending.type)} ${pending.title}\n\n` +
                `${pending.content}\n\n` +
                `━━━━━━━━━━━━━━━━━━\n` +
                `-# Victus Cloud • ${new Date().toLocaleDateString()}`
            )
        )
    // Note: ContainerBuilder doesn't support thumbnails directly - use embed or media gallery
}

function getTypeEmoji(type: string): string {
    return {
        info: 'ℹ️',
        warning: '⚠️',
        success: '✅',
        error: '❌',
    }[type] || 'ℹ️';
}

function getTypeAccent(type: string): number {
    return {
        info: ComponentsV2.Accents.info,
        warning: ComponentsV2.Accents.warning,
        success: ComponentsV2.Accents.success,
        error: ComponentsV2.Accents.danger,
    }[type] || ComponentsV2.Accents.info;
}
