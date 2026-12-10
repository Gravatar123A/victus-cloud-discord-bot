import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import type { Command } from '../types/index.js';
import { ComponentsV2 } from '../embeds/componentsV2.js';
import { logger } from '../utils/logger.js';
import { getRandomFunGif } from '../utils/funGifs.js';

const V2 = ComponentsV2.IS_COMPONENTS_V2;
const EPH = MessageFlags.Ephemeral;

const EMOJIS = {
    slap: '👋',
    punch: '👊',
    murder: '🔪',
    kiss: '💋',
    marry: '💍',
} as const;

const TITLES = {
    slap: { header: '🖐️ **Whack!**', line: '<@TARGET> just took a slap from <@USER>.' },
    punch: { header: '💥 **Pow!**', line: '<@TARGET> just got punched by <@USER>.' },
    murder: { header: '💀 **Rest in Peace.**', line: '<@TARGET> was brutally murdered by <@USER>.' },
    kiss: { header: '💕 **Mwah!**', line: '<@TARGET> just got kissed by <@USER>.' },
    marry: { header: '💒 **Just Married!**', line: '💍 **Bride/Groom 1:** <@TARGET>\n💍 **Bride/Groom 2:** <@PARTNER>\n\nCongratulations! May your love last forever. ❤️' },
} as const;

const ACCENTS = {
    slap: ComponentsV2.Accents.info,
    punch: ComponentsV2.Accents.info,
    murder: ComponentsV2.Accents.danger,
    kiss: ComponentsV2.Accents.info,
    marry: ComponentsV2.Accents.success,
} as const;

async function warnSelf(interaction: any, kind: keyof typeof EMOJIS) {
    await interaction.reply({
        components: [ComponentsV2.warningContainer(`${EMOJIS[kind]} Self-${kind.charAt(0).toUpperCase() + kind.slice(1)} Detected`, `You tried to ${kind} yourself. That does not work.`)],
        flags: V2,
    });
}

async function warnBot(interaction: any, kind: keyof typeof EMOJIS) {
    const reasons = {
        slap: 'You cannot slap a bot. They have no nerves.',
        punch: 'You cannot punch a bot. Metal hurts your fist more.',
        murder: 'You murdered a bot. The bot is already immortal.',
        kiss: 'You kissed a bot. It did not feel it.',
        marry: 'You cannot marry a bot. They do not sign marriage certificates.',
    } as const;
    await interaction.reply({
        components: [ComponentsV2.warningContainer(`${EMOJIS[kind]} Robot Target`, reasons[kind])],
        flags: V2,
    });
}

export const funCommand: Command = {
    data: new SlashCommandBuilder()
        .setName('fun')
        .setDescription('Fun actions against a user, like slap, punch, murder, kiss, or marry')
        .setDMPermission(false)
        .addSubcommand(sub =>
            sub
                .setName('slap')
                .setDescription('Slap a user with a funny GIF')
                .addUserOption(opt => opt.setName('user').setDescription('The user to slap').setRequired(true))
        )
        .addSubcommand(sub =>
            sub
                .setName('punch')
                .setDescription('Punch a user with a funny GIF')
                .addUserOption(opt => opt.setName('user').setDescription('The user to punch').setRequired(true))
        )
        .addSubcommand(sub =>
            sub
                .setName('murder')
                .setDescription('Dramatically murder a user with a funny GIF')
                .addUserOption(opt => opt.setName('user').setDescription('The user to murder').setRequired(true))
        )
        .addSubcommand(sub =>
            sub
                .setName('kiss')
                .setDescription('Kiss a user with a cute GIF')
                .addUserOption(opt => opt.setName('user').setDescription('The user to kiss').setRequired(true))
        )
        .addSubcommand(sub =>
            sub
                .setName('marry')
                .setDescription('Marry two users in a fun ceremony')
                .addUserOption(opt => opt.setName('user').setDescription('The first user to marry').setRequired(true))
                .addUserOption(opt => opt.setName('user2').setDescription('The second user to marry').setRequired(false))
        ),

    async execute(interaction) {
        const subcommand = interaction.options.getSubcommand();
        const guild = interaction.guild;

        if (!guild) {
            await interaction.reply({
                content: '❌ This command can only be used in a server.',
                flags: EPH,
            });
            return;
        }

        if (subcommand === 'slap' || subcommand === 'punch' || subcommand === 'murder' || subcommand === 'kiss') {
            const user = interaction.options.getUser('user', true);

            if (user.id === interaction.user.id) {
                await warnSelf(interaction, subcommand as 'slap' | 'punch' | 'murder' | 'kiss');
                return;
            }

            if (user.bot) {
                await warnBot(interaction, subcommand as 'slap' | 'punch' | 'murder' | 'kiss');
                return;
            }

            const tag = user.tag;
            logger.info(`${EMOJIS[subcommand]} [${subcommand.charAt(0).toUpperCase() + subcommand.slice(1)}] ${interaction.user.tag} ${subcommand}ed ${tag}`);
            const gifUrl = await getRandomFunGif(subcommand);

            await interaction.reply({
                components: [ComponentsV2.baseContainer(ACCENTS[subcommand])
                    .addTextDisplayComponents(ComponentsV2.text(`-# ${TITLES[subcommand].header}\n\n${TITLES[subcommand].line.replace('<@TARGET>', `<@${user.id}>`).replace('<@USER>', `<@${interaction.user.id}>`)}`))
                    .addMediaGalleryComponents(ComponentsV2.mediaGallery(gifUrl))],
                flags: V2,
            }).catch((error) => logger.error(`Error replying to /fun ${subcommand}:`, error));
            return;
        }

        if (subcommand === 'marry') {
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
                await warnBot(interaction, 'marry');
                return;
            }

            logger.info(`${EMOJIS.marry} [Marry] ${user.tag} 💕 ${partner.tag}`);
            const gifUrl = await getRandomFunGif('marry');

            await interaction.reply({
                components: [ComponentsV2.baseContainer(ACCENTS.marry)
                    .addTextDisplayComponents(ComponentsV2.text(`-# ${TITLES.marry.header}\n\n${TITLES.marry.line.replace('<@TARGET>', `<@${user.id}>`).replace('<@PARTNER>', `<@${partner.id}>`)}`))
                    .addMediaGalleryComponents(ComponentsV2.mediaGallery(gifUrl))],
                flags: V2,
            }).catch((error) => logger.error('Error replying to /fun marry:', error));
            return;
        }

        await interaction.reply({
            content: '❌ Unknown fun action.',
            flags: EPH,
        });
    },
};
