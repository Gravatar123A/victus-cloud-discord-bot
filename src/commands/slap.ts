import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import type { Command } from '../types/index.js';
import { ComponentsV2 } from '../embeds/componentsV2.js';
import { logger } from '../utils/logger.js';
import { getRandomFunGif } from '../utils/funGifs.js';

const V2 = ComponentsV2.IS_COMPONENTS_V2;
const EPH = MessageFlags.Ephemeral;

export const slapCommand: Command = {
    data: new SlashCommandBuilder()
        .setName('slap')
        .setDescription('Slap a user with a funny GIF')
        .setDMPermission(false)
        .addUserOption(opt =>
            opt.setName('user')
                .setDescription('The user to slap')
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
                components: [ComponentsV2.warningContainer('Self-Slap Detected', 'You tried to slap yourself. That does not work.')],
                flags: V2,
            });
            return;
        }

        if (user.bot) {
            await interaction.reply({
                components: [ComponentsV2.warningContainer('Robot Target', 'You cannot slap a bot. They have no nerves.')],
                flags: V2,
            });
            return;
        }

        logger.info(`👋 [Slap] ${interaction.user.tag} slapped ${user.tag}`);
        const gifUrl = await getRandomFunGif('slap');

        await interaction.reply({
            components: [ComponentsV2.baseContainer(ComponentsV2.Accents.info)
                .addTextDisplayComponents(ComponentsV2.text(`-# 🖐️ **Whack!**\n\n` +
                    `<@${user.id}> just took a slap from <@${interaction.user.id}>.`))
                .addMediaGalleryComponents(ComponentsV2.mediaGallery(gifUrl))],
            flags: V2,
        }).catch(() => undefined);
    },
};
