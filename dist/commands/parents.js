import { MessageFlags } from 'discord.js';
import { ComponentsV2 } from '../embeds/componentsV2.js';
import { isVictusStaffOrAdmin } from '../utils/staffAuth.js';
import { logger } from '../utils/logger.js';
export const MERGE_GROUPS = [
    {
        name: 'mod',
        description: 'Moderation and server setup actions',
        children: ['ban', 'kick', 'timeout', 'unban', 'untimeout', 'purge', 'warn', 'dm', 'prefix', 'setprefix', 'automod', 'antinuke'],
    },
    {
        name: 'eco',
        description: 'Economy, rank, reputation, and community rewards',
        children: ['economy', 'rank', 'rep', 'reputation', 'community-coins', 'owner-stats', 'battlepass', 'claim', 'free-server'],
    },
    {
        name: 'game',
        description: 'Games, battles, mobs, and mini games',
        children: ['battle', 'boss', 'attack', 'cast', 'tame', 'zoo', 'rps', 'tictactoe', 'connect4', 'host'],
    },
    {
        name: 'tools',
        description: 'Server tools, tickets, resources, and Minecraft helpers',
        children: [
            'staffai', 'manualdclink', 'urlrequest', 'ticketpanel', 'ticektpanel', 'link-panel', 'linkpanel',
            'vpsstats', 'mc-skin', 'mc-status', 'mc-whitelist', 'backup-world', 'suggest', 'whitelist',
        ],
    },
    {
        name: 'res',
        description: 'Share and apply resources across servers',
        children: ['share-resource', 'mass-share-resource', 'resource-apply'],
    },
];
/** Build one parent command for each merge group. */
export function buildParents(allCommands, skipNames, resolveChild) {
    const byName = new Map();
    for (const command of allCommands)
        byName.set(command.data.name, command);
    const parents = [];
    const mergedChildNames = new Set();
    for (const group of MERGE_GROUPS) {
        const subcommands = [];
        for (const name of group.children) {
            if (skipNames.has(name))
                continue;
            const child = byName.get(name);
            if (!child) {
                logger.warn(`Merge group /${group.name}: no command named "${name}" found, skipped.`);
                continue;
            }
            const json = child.data.toJSON();
            const hasOwnSubcommands = (json.options ?? []).some((o) => o.type === 1 || o.type === 2);
            if (hasOwnSubcommands) {
                logger.warn(`Merge group /${group.name}: "${name}" already has sub-commands, kept separate.`);
                continue;
            }
            subcommands.push({
                type: 1,
                name: json.name,
                description: json.description,
                options: json.options ?? [],
            });
            mergedChildNames.add(name);
        }
        if (subcommands.length === 0)
            continue;
        const payload = {
            type: 1,
            name: group.name,
            description: group.description,
            dm_permission: false,
            options: subcommands,
        };
        const data = {
            name: group.name,
            toJSON: () => payload,
        };
        const parent = {
            data,
            async execute(interaction) {
                const sub = interaction.options.getSubcommand(true);
                const child = resolveChild(sub);
                if (!child) {
                    await interaction.reply({
                        content: `❌ /${group.name} ${sub} is not available right now.`,
                        flags: MessageFlags.Ephemeral,
                    }).catch(() => undefined);
                    return;
                }
                if (child.adminOnly) {
                    const isStaff = await isVictusStaffOrAdmin(interaction.user, interaction.client);
                    if (!isStaff) {
                        await interaction.reply({
                            components: [ComponentsV2.errorContainer('Permission Denied', 'This command controls Victus Cloud infrastructure and is strictly restricted to verified platform administrators.')],
                            flags: ComponentsV2.IS_COMPONENTS_V2 | MessageFlags.Ephemeral,
                        }).catch(() => undefined);
                        return;
                    }
                }
                await child.execute(interaction);
            },
            async autocomplete(interaction) {
                const sub = interaction.options.getSubcommand(true);
                const child = resolveChild(sub);
                if (!child?.autocomplete)
                    return;
                await child.autocomplete(interaction);
            },
        };
        parents.push(parent);
    }
    return { parents, mergedChildNames };
}
