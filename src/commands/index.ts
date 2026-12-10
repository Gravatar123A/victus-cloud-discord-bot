import { rpsCommand, ticTacToeCommand, connect4Command } from './pvp.js';
import { Client, Collection, SlashCommandBuilder } from 'discord.js';
import type { Command } from '../types/index.js';
import { logger } from '../utils/logger.js';

// Import commands
import { slapCommand, punchCommand, kissCommand, murderCommand, marryCommand } from './oldfun.js';
import { buildParents } from './parents.js';
import { funCommand } from './fun.js';
import { linkCommand } from './link.js';
import { unlinkCommand } from './unlink.js';
import { serversCommand } from './servers.js';
import { servicesCommand } from './services.js';
import { invoicesCommand } from './invoices.js';
import { helpCommand } from './help.js';
import { adminCommand } from './admin/index.js';
import { configCommand } from './config.js';
import { userCommand } from './user.js';
import { ticketCommand } from './ticket.js';
import { ticketAiCommand } from './ticketai.js';
import { urlRequestCommand } from './urlrequest.js';
import { ticketPanelCommand, ticketPanelAliasCommand } from './ticket-panel.js';
import { preferencesCommand } from './preferences.js';
import { announceCommand } from './announce.js';
import { anncCommand } from './annc.js';
import { accountCommand } from './account.js';
import { linkPanelAliasCommand, linkPanelCommand } from './link-panel.js';
import { createAccountCommand } from './create-account.js';
import { askCommand } from './ask.js';
import { aiKnowledgeCommand } from './aiknowledge.js';
import { summonCommand } from './summon.js';
import { economyCommand } from './economy.js';
import { musicCommands } from './music/index.js';
import { prefixCommand, setprefixCommand } from './prefix.js';
import { embedCommand, embedListActionButtons, embedLinksRouter } from './embed.js';
import { suggestCommand, suggestionCommand } from './suggest.js';
import { giveawayCommand } from './giveaway.js';
import { leaveCommand } from './leave.js';
import { customcmdCommand } from './customcmd.js';
import { welcomeCommand } from './welcome.js';
import { staffAppCommand } from './staff-app.js';
import { j2cCommand } from './j2c.js';
import { warnCommand } from './warn.js';
import { dmCommand } from './dm.js';
import { playlistCommand } from './playlist.js';
import { afkCommand } from './afk.js';
import { purgeCommand } from './purge.js';
import { kickCommand } from './kick.js';
import { banCommand } from './ban.js';
import { timeoutCommand } from './timeout.js';
import { vpsStatsCommand } from './vpsstats.js';
import { pollCommand } from './poll.js';
import { auditLogCommand } from './auditLog.js';
import { reactRolesCommand } from './reactroles.js';
import { serverStatsCommand } from './serverstats.js';
import { unbanCommand } from './unban.js';
import { untimeoutCommand } from './untimeout.js';
import { whitelistCommand } from './whitelist.js';
import { communityCoinsCommand } from './community-coins.js';
import { levelCommand } from './level.js';
import { rankCommand } from './rank.js';
import { wrappedCommand } from './wrapped.js';
import { wrappedLive } from '../services/wrappedActivity.js';
import { shareResourceCommand } from './shareResource.js';
import { massShareResourceCommand } from './massShareResource.js';
import { resourceApplyCommand } from './resourceApply.js';
import { manualDcLinkCommand } from './manualdclink.js';
import { currencyCommand } from './currency.js';
import { pricingCommand } from './pricing.js';
import { leaderboardCommand } from './leaderboard.js';
import { levelChannelCommand } from './levelChannel.js';
import { invitesCommand } from './invites.js';
import { staffaiCommand } from './staffai.js';
import { pingCommand } from './ping.js';
import { pingAdminCommand } from './ping-admin.js';
import { antinukeCommand } from './antinuke.js';
import { browseCommand } from './browse.js';
import { statusCommand } from './status.js';
import { setupCommand } from './setup.js';
import { giveCommand } from './give.js';
import { coinCommand } from './coin.js';
import { reputationCommand, repViewCommand } from './reputation.js';


// Viral Expansion Engine commands
import { ownerStatsCommand } from './ownerStats.js';
import { hostPromoCommand, freeServerCommand } from './hostPromo.js';
import { rpgCommand, mineCommand, fishCommand, sellCommand, craftCommand } from './rpg.js';
import { tameCommand, zooCommand, battleCommand } from './mobGacha.js';
import { bossCommand, attackCommand, castCommand } from './worldBoss.js';
import { mcSkinCommand, mcStatusCommand, mcWhitelistCommand, serverCommand } from './mcUtils.js';
import { backupWorldCommand } from './lifeboat.js';
import { battlepassCommand, claimAirDropCommand, smpNetworkCommand, warCommand } from './community.js';
import { extraOwnerCommand } from './extraowner.js';
import { countingCommand } from './counting.js';
import { gtnCommand } from './gtn.js';
import { unscrambleCommand } from './unscramble.js';
import { resourceSyncCommand } from './resourceSync.js';
import { automodCommand } from './automod.js';

// Export command collection
export const commands = new Collection<string, Command>();

// Register all commands
const allCommands: Command[] = [
    rpsCommand, ticTacToeCommand, connect4Command,
    slapCommand,
    punchCommand,
    kissCommand,
    murderCommand,
    marryCommand,
    funCommand,
    pingCommand,
    pingAdminCommand,
    staffaiCommand,
    shareResourceCommand,
    massShareResourceCommand,
    resourceApplyCommand,
    manualDcLinkCommand,
    currencyCommand,
    pricingCommand,
    linkCommand,
    unlinkCommand,
    serversCommand,
    servicesCommand,
    invoicesCommand,
    helpCommand,
    adminCommand,
    configCommand,
    userCommand,
    ticketCommand,
    ticketAiCommand,
    urlRequestCommand,
    ticketPanelCommand,
    ticketPanelAliasCommand,
    preferencesCommand,
    announceCommand,
    anncCommand,
    accountCommand,
    linkPanelCommand,
    linkPanelAliasCommand,
    createAccountCommand,
    askCommand,
    aiKnowledgeCommand,
    summonCommand,
    economyCommand,
    prefixCommand,
    setprefixCommand,
    embedCommand,
    embedListActionButtons,
    embedLinksRouter,
    suggestCommand,
    suggestionCommand,
    giveawayCommand,
    leaveCommand,
    customcmdCommand,
    welcomeCommand,
    staffAppCommand,
    j2cCommand,
    warnCommand,
    dmCommand,
    playlistCommand,
    afkCommand,
    purgeCommand,
    kickCommand,
    banCommand,
    timeoutCommand,
    vpsStatsCommand,
    pollCommand,
    auditLogCommand,
    reactRolesCommand,
    serverStatsCommand,
    unbanCommand,
    untimeoutCommand,
    whitelistCommand,
    antinukeCommand,
    automodCommand,
    extraOwnerCommand,
    communityCoinsCommand,
    levelCommand,
    rankCommand,
    ...(wrappedLive ? [wrappedCommand] : []),
    levelChannelCommand,
    leaderboardCommand,
    invitesCommand,
    ownerStatsCommand,
    hostPromoCommand,
    freeServerCommand,
    rpgCommand,
    mineCommand,
    fishCommand,
    sellCommand,
    craftCommand,
    tameCommand,
    zooCommand,
    battleCommand,
    bossCommand,
    attackCommand,
    castCommand,
    mcSkinCommand,
    mcStatusCommand,
    mcWhitelistCommand,
    serverCommand,
    backupWorldCommand,
    battlepassCommand,
    claimAirDropCommand,
    smpNetworkCommand,
    warCommand,
    browseCommand,
    statusCommand,
    setupCommand,
    countingCommand,
    gtnCommand,
    giveCommand,
    unscrambleCommand,
    resourceSyncCommand,
    coinCommand,
    reputationCommand,
    repViewCommand,
    ...musicCommands,
];


/**
 * Command names meant to work globally and in DMs.
 * All other commands are server-only (registered per-guild with dm_permission: false).
 */
export const GLOBAL_COMMAND_NAMES = [
    'ping',
    'ping-admin',
    'help',
    'link',
    'unlink',
    'servers',
    'browse',
    'status',
    'services',
    'invoices',
    'ask',
    'currency',
    'pricing',
    'account',
    'create-account',
    'preferences',
    'level',
    'rpg',
    'mine',
    'fish',
    'sell',
    'fun',
] as const;

// Merge same-category commands into a few parent commands so Discord does not
// hit the 100 slash-command limit per guild.
const { parents: mergedParents, mergedChildNames } = buildParents(
    allCommands,
    new Set<string>(GLOBAL_COMMAND_NAMES),
    (name) => commands.get(name),
);

/** Every top-level slash command that gets registered (old names are merged away). */
const catalog: Command[] = [...allCommands, ...mergedParents];

for (const command of catalog) {
    commands.set(command.data.name, command);
}

/**
 * Load commands into the client
 */
export async function loadCommands(client: Client): Promise<void> {
    for (const [name, command] of commands) {
        client.commands.set(name, command);
        logger.debug(`Loaded command: ${name}`);
    }
}

/**
 * Get all command data for registration (complete catalog)
 */
export function getCommandData() {
    return catalog
        .filter((cmd) => !cmd.data.name.startsWith('_') && !mergedChildNames.has(cmd.data.name))
        .map((cmd) => cmd.data.toJSON());
}

/**
 * Get Global (DM-enabled) command payloads with dm_permission: true
 */
export function getGlobalCommandData() {
    return catalog
        .filter((cmd) => !cmd.data.name.startsWith('_') && !mergedChildNames.has(cmd.data.name) && (GLOBAL_COMMAND_NAMES as readonly string[]).includes(cmd.data.name))
        .map((cmd) => {
            const json = cmd.data.toJSON();
            return { ...json, dm_permission: true };
        });
}

/**
 * Get Guild-only (server-scoped) command payloads with dm_permission: false
 */
export function getGuildCommandData() {
    return catalog
        .filter((cmd) => !cmd.data.name.startsWith('_') && !mergedChildNames.has(cmd.data.name) && !(GLOBAL_COMMAND_NAMES as readonly string[]).includes(cmd.data.name))
        .map((cmd) => {
            const json = cmd.data.toJSON();
            return { ...json, dm_permission: false };
        });
}

/**
 * Build a compact sub-command tree for a heavy parent command.
 * The parent keeps one top-level entry in the command inventory.
 * Its real behavior moves into named sub-commands under that parent.
 */
export function makeSubcommandPayload(
    parentName: string,
    description: string,
    subcommands: { name: string; description: string }[],
) {
    return new SlashCommandBuilder()
        .setName(parentName)
        .setDescription(description)
        .addSubcommandGroup(
            group => {
                for (const sub of subcommands) {
                    group.addSubcommand(
                        subCmd => subCmd
                            .setName(sub.name)
                            .setDescription(sub.description)
                    );
                }
                return group;
            },
        )
        .toJSON();
}
