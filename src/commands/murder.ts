import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import type { Command } from '../types/index.js';
import { ComponentsV2 } from '../embeds/componentsV2.js';
import { logger } from '../utils/logger.js';
import { getRandomFunGif } from '../utils/funGifs.js';

const V2 = ComponentsV2.IS_COMPONENTS_V2;

export const murderCommand: Command = {
    data: new SlashCommandBuilder()
        .setName('murder')
        .setDescription('Dramatically murder a user with a funny GIF')
        .setDMPermission(false)
        .addUserOption(opt =>
            opt.setName('user')
                .setDescription('The user to murder')
                .setRequired(true)
        ),

    async execute(interaction) {
        const user = interaction.options.getUser('user', true);

        if (user.id === interaction.user.id) {
            await interaction.reply({
                components: [ComponentsV2.warningContainer('Suicide Warning', 'You tried to murder yourself. Please seek help.')],
                flags: V2,
            });
            return;
        }

        if (user.bot) {
            await interaction.reply({
                components: [ComponentsV2.warningContainer('Bot Murder', 'You murdered a bot. The bot is already immortal.')],
                flags: V2,
            });
            return;
        }

        logger.info(`🔪 [Murder] ${interaction.user.tag} murdered ${user.tag}`);
        const gifUrl = await getRandomFunGif('murder');

        await interaction.reply({
            components: [ComponentsV2.baseContainer(ComponentsV2.Accents.danger)
                .addTextDisplayComponents(ComponentsV2.text(`-# 💀 **Rest in Peace.**\n\n` +
                    `<@${user.id}> was brutally murdered by <@${interaction.user.id}>.`))
                .addMediaGalleryComponents(ComponentsV2.mediaGallery(gifUrl))],
            flags: V2,
        }).catch(() => undefined);
    },
};
