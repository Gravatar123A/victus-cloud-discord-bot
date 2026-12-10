import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import type { Command } from '../types/index.js';
import { ComponentsV2 } from '../embeds/componentsV2.js';
import { logger } from '../utils/logger.js';
import { getRandomFunGif } from '../utils/funGifs.js';

const V2 = ComponentsV2.IS_COMPONENTS_V2;
const EPH = MessageFlags.Ephemeral;

export const punchCommand: Command = {
    data: new SlashCommandBuilder()
        .setName('punch')
        .setDescription('Punch a user with a funny GIF')
        .setDMPermission(false)
        .addUserOption(opt =>
            opt.setName('user')
                .setDescription('The user to punch')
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
                components: [ComponentsV2.warningContainer('Self-Punch Detected', 'You tried to punch yourself. That only hurts you.')],
                flags: V2,
            });
            return;
        }

        if (user.bot) {
            await interaction.reply({
                components: [ComponentsV2.warningContainer('Robot Target', 'You cannot punch a bot. Metal hurts your fist more.')],
                flags: V2,
            });
            return;
        }

        logger.info(`👊 [Punch] ${interaction.user.tag} punched ${user.tag}`);
        const gifUrl = await getRandomFunGif('punch');

        await interaction.reply({
            components: [ComponentsV2.baseContainer(ComponentsV2.Accents.info)
                .addTextDisplayComponents(ComponentsV2.text(`-# 💥 **Pow!**\n\n` +
                    `<@${user.id}> just got punched by <@${interaction.user.id}>.`))
                .addMediaGalleryComponents(ComponentsV2.mediaGallery(gifUrl))],
            flags: V2,
        }).catch(() => undefined);
    },
};
