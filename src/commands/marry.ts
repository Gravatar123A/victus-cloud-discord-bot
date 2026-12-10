import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import type { Command } from '../types/index.js';
import { ComponentsV2 } from '../embeds/componentsV2.js';
import { logger } from '../utils/logger.js';
import { getRandomFunGif } from '../utils/funGifs.js';

const V2 = ComponentsV2.IS_COMPONENTS_V2;

export const marryCommand: Command = {
    data: new SlashCommandBuilder()
        .setName('marry')
        .setDescription('Marry two users in a fun ceremony')
        .setDMPermission(false)
        .addUserOption(opt =>
            opt.setName('user')
                .setDescription('The user to marry')
                .setRequired(true)
        )
        .addUserOption(opt =>
            opt.setName('user2')
                .setDescription('The second user to marry')
                .setRequired(false)
        ),

    async execute(interaction) {
        const user = interaction.options.getUser('user', true);
        const user2 = interaction.options.getUser('user2', false);
        const partner = user2 ?? interaction.user;

        if (user.id === partner.id) {
            await interaction.reply({
                components: [ComponentsV2.warningContainer('Self-Marriage', 'You cannot marry yourself. Unless you are a narcissist.')],
                flags: V2,
            });
            return;
        }

        if (user.bot || partner.bot) {
            await interaction.reply({
                components: [ComponentsV2.warningContainer('Robot Wedding', 'You cannot marry a bot. They do not sign marriage certificates.')],
                flags: V2,
            });
            return;
        }

        logger.info(`💍 [Marry] ${user.tag} 💕 ${partner.tag}`);
        const gifUrl = await getRandomFunGif('marry');

        await interaction.reply({
            components: [ComponentsV2.baseContainer(ComponentsV2.Accents.success)
                .addTextDisplayComponents(ComponentsV2.text(`-# 💒 **Just Married!**\n\n` +
                    `💍 **Bride/Groom 1:** <@${user.id}>\n` +
                    `💍 **Bride/Groom 2:** <@${partner.id}>\n\n` +
                    `Congratulations! May your love last forever. ❤️`))
                .addMediaGalleryComponents(ComponentsV2.mediaGallery(gifUrl))],
            flags: V2,
            }).catch(() => undefined);
    },
};
