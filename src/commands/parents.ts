import { MessageFlags } from 'discord.js';
import type { Command } from '../types/index.js';
import { ComponentsV2 } from '../embeds/componentsV2.js';
import { isVictusStaffOrAdmin } from '../utils/staffAuth.js';
import { logger } from '../utils/logger.js';

/**
 * Parent (merged) commands.
 *
 * A parent is one top-level slash command. Each entry of its group becomes a
 * sub-command with the same options, and the parent forwards the interaction to
 * the old command handler. This drops the number of top-level commands Discord
 * has to store per guild, which is capped at 100.
 *
 * Only options-only commands can be merged. A command that already has its own
 * sub-commands stays as it is.
 */
export interface MergeGroup {
    name: string;
    description: string;
    children: string[];
}

export const MERGE_GROUPS: MergeGroup[] = [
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

export interface MergeResult {
    parents: Command[];
    mergedChildNames: Set<string>;
}

/** Build one parent command for each merge group. */
export function buildParents(
    allCommands: Command[],
    skipNames: ReadonlySet<string>,
    resolveChild: (name: string) => Command | undefined,
): MergeResult {
    const byName = new Map<string, Command>();
    for (const command of allCommands) byName.set(command.data.name, command);

    const parents: Command[] = [];
    const mergedChildNames = new Set<string>();

    for (const group of MERGE_GROUPS) {
        const subcommands: any[] = [];

        for (const name of group.children) {
            if (skipNames.has(name)) continue;

            const child = byName.get(name);
            if (!child) {
                logger.warn(`Merge group /${group.name}: no command named "${name}" found, skipped.`);
                continue;
            }

            const json = child.data.toJSON() as any;
            const hasOwnSubcommands = (json.options ?? []).some((o: any) => o.type === 1 || o.type === 2);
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

        if (subcommands.length === 0) continue;

        const payload = {
            type: 1,
            name: group.name,
            description: group.description,
            dm_permission: false,
            options: subcommands,
        };

        const data: any = {
            name: group.name,
            toJSON: () => payload,
        };

        const parent: Command = {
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
                            components: [ComponentsV2.errorContainer(
                                'Permission Denied',
                                'This command controls Victus Cloud infrastructure and is strictly restricted to verified platform administrators.',
                            )],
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
                if (!child?.autocomplete) return;
                await child.autocomplete(interaction);
            },
        };

        parents.push(parent);
    }

    return { parents, mergedChildNames };
}
