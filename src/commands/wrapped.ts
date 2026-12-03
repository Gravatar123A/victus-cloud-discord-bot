import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, SlashCommandBuilder } from 'discord.js';
import type { Command } from '../types/index.js';
import { wrappedLive } from '../services/wrappedActivity.js';

export const wrappedCommand: Command = {
    data: new SlashCommandBuilder()
        .setName('wrapped')
        .setDescription('Open your private Victus year-in-review'),
    cooldown: 5,
    async execute(interaction) {
        if (!wrappedLive) {
            await interaction.reply({ content: 'Victus Wrapped is not open yet.', flags: MessageFlags.Ephemeral });
            return;
        }
        await interaction.reply({
            content: 'Your worlds, wins, and time with the community. Sign in to Victus to open your private recap.',
            flags: MessageFlags.Ephemeral,
            components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
                new ButtonBuilder().setStyle(ButtonStyle.Link)
                    .setLabel('Open your Wrapped').setURL('https://victuscloud.com/dashboard/wrapped'),
            )],
        });
    },
};
