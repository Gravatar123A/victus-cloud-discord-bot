import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import type { Command } from '../types/index.js';
import { ComponentsV2 } from '../embeds/componentsV2.js';
import { logger } from '../utils/logger.js';
import { getRandomFunGif } from '../utils/funGifs.js';

const V2 = ComponentsV2.IS_COMPONENTS_V2;
const EPH = MessageFlags.Ephemeral;

export const kissCommand: Command = {
    data: new SlashCommandBuilder()
        .setName('kiss')
        .setDescription('Kiss a user with a cute GIF')
        .setDMPermission(false)
        .addUserOption(opt =>
            opt.setName('user')
                .setDescription('The user to kiss')
                .setRequired(true)
        ),

    async execute(interaction) {
        const user = interaction.options.getUser('user', true);
        const guild = interaction.guild;

        if (!guild) {
            await interaction.reply({
                content: '❌ This command can only be used in a server.',
                flags: EPH,
            });
            return;
        }

        if (user.id === interaction.user.id) {
            await interaction.reply({
                components: [ComponentsV2.warningContainer('Solo Kiss', 'You kissed yourself. Very romantic.')],
                flags: V2,
            });
            return;
        }

        if (user.bot) {
            await interaction.reply({
                components: [ComponentsV2.warningContainer('Robot Kiss', 'You kissed a bot. It did not feel it.')],
                flags: V2,
            });
            return;
        }

        logger.info(`💋 [Kiss] ${interaction.user.tag} kissed ${user.tag}`);
        const gifUrl = await getRandomFunGif('kiss');

        await interaction.reply({
            components: [ComponentsV2.baseContainer(ComponentsV2.Accents.info)
                .addTextDisplayComponents(ComponentsV2.text(`-# 💕 **Mwah!**\n\n` +
                    `<@${user.id}> just got kissed by <@${interaction.user.id}>.`))
                .addMediaGalleryComponents(ComponentsV2.mediaGallery(gifUrl))],
            flags: V2,
        }).catch(() => undefined);
    },
};
