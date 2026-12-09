import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import type { Command } from '../types/index.js';
import { ComponentsV2 } from '../embeds/componentsV2.js';
import { VICTUS_COLORS } from '../types/index.js';
import { reputationService, type RepAwardResult } from '../services/reputation.js';
import { config } from '../config.js';

const V2 = ComponentsV2.IS_COMPONENTS_V2;

function failureMessage(result: RepAwardResult): string {
    switch (result.reason) {
        case 'self':
            return 'You cannot give Reputation to yourself — rep someone who helped **you**.';
        case 'cooldown':
            return `You already gave Reputation to that member recently. You can rep the same person again after **${config.reputation.sameTargetCooldownHours}h**.`;
        case 'daily_limit':
            return `You have reached today's Reputation limit (**${config.reputation.giverDailyLimit}**). Come back tomorrow!`;
        case 'giver_not_linked':
            return 'Run `/link` to connect your Victus Cloud account before giving Reputation.';
        case 'duplicate':
            return 'That Reputation was already counted.';
        case 'disabled':
            return 'The Reputation system is currently disabled.';
        default:
            return 'Could not give Reputation right now. Please try again in a moment.';
    }
}

export const reputationCommand: Command = {
    data: new SlashCommandBuilder()
        .setName('rep')
        .setDescription('Give +1 Reputation to a member who helped you')
        .setDMPermission(false)
        .addUserOption((opt) =>
            opt.setName('user').setDescription('The member who helped you').setRequired(true),
        )
        .addStringOption((opt) =>
            opt.setName('reason').setDescription('What did they help with?').setMaxLength(120).setRequired(false),
        ),
    cooldown: 3,
    requiresLink: true,
    async execute(interaction) {
        const target = interaction.options.getUser('user', true);
        const reason = interaction.options.getString('reason') ?? undefined;

        if (target.bot) {
            await interaction.reply({
                components: [ComponentsV2.errorContainer('Cannot give Reputation', 'Bots cannot receive Reputation.')],
                flags: MessageFlags.Ephemeral | V2,
            } as any);
            return;
        }
        if (target.id === interaction.user.id) {
            await interaction.reply({
                components: [ComponentsV2.warningContainer('Not so fast', 'You cannot give Reputation to yourself — rep someone who helped **you**.')],
                flags: MessageFlags.Ephemeral | V2,
            } as any);
            return;
        }

        await interaction.deferReply({ flags: MessageFlags.Ephemeral | V2 });

        const result = await reputationService.awardViaCommand(
            interaction.user.id,
            target.id,
            interaction.guildId ?? undefined,
            interaction.channelId,
            reason,
        );

        if (!result.awarded) {
            await interaction.editReply({
                components: [ComponentsV2.warningContainer('Reputation not given', failureMessage(result))],
                flags: V2,
            } as any);
            return;
        }

        // Public confirmation, mirroring the community bot ("Gave +1 Rep to ...").
        // Sent as Components V2 (never legacy `content`) because the interaction
        // was deferred with IS_COMPONENTS_V2 — mixing content with that flag is
        // rejected by Discord (error 50035).
        if (config.reputation.announce) {
            const reasonText = reason ? ` · ${reason}` : '';
            const totalText = result.total != null ? ` · Total: **${result.total} Rep**` : '';
            await interaction
                .followUp({
                    components: [
                        ComponentsV2.baseContainer(VICTUS_COLORS.primary).addTextDisplayComponents(
                            ComponentsV2.text(`🔺 Gave **+1 Rep** to <@${target.id}>${reasonText}${totalText}`),
                        ),
                    ],
                    allowedMentions: { parse: [], users: [target.id] },
                    flags: V2,
                })
                .catch(() => undefined);
        }

        const reward = result.receiverLinked
            ? `They earned **+${config.reputation.coinsPerRep} COINS** and **+${config.reputation.xpPerRep} XP**.`
            : `<@${target.id}> has not linked a Victus Cloud account yet — the Rep is recorded and their rewards unlock the moment they run \`/link\`.`;

        await interaction.editReply({
            components: [
                ComponentsV2.baseContainer(VICTUS_COLORS.success).addTextDisplayComponents(
                    ComponentsV2.text(`# 🔺 +1 Reputation\nYou gave <@${target.id}> a reputation point. ${reward}`),
                ),
            ],
            flags: V2,
        } as any);
    },
};

export const repViewCommand: Command = {
    data: new SlashCommandBuilder()
        .setName('reputation')
        .setDescription('View reputation, rank, and how to earn it')
        .setDMPermission(false)
        .addUserOption((opt) =>
            opt.setName('user').setDescription('View another member').setRequired(false),
        ),
    cooldown: 5,
    async execute(interaction) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral | V2 });

        const target = interaction.options.getUser('user') ?? interaction.user;
        const info = await reputationService.getReputation(target.id);

        const rankLine = info.rank != null ? `  ·  Rank **#${info.rank}**` : '';
        const linkedLine = info.linked
            ? ''
            : `\n\n⚠️ This member has not linked a Victus Cloud account yet. Run \`/link\` to start converting Reputation into COINS and XP.`;

        const body =
            `# 🔺 ${target.username} — Reputation\n` +
            `**${info.rep} Rep**${rankLine}\n\n` +
            `**How to earn Reputation**\n` +
            `> 🤝 Help someone and get a thank-you reply\n` +
            `> 💬 Stay active and hold a conversation in chat\n` +
            `> 🔺 Receive \`/rep\` from other members\n\n` +
            `Every Rep awards **+${config.reputation.coinsPerRep} COINS** and **+${config.reputation.xpPerRep} XP** to the receiver's Victus account.` +
            linkedLine;

        await interaction.editReply({
            components: [
                ComponentsV2.baseContainer(VICTUS_COLORS.primary).addTextDisplayComponents(ComponentsV2.text(body)),
            ],
            flags: V2,
        } as any);
    },
};
