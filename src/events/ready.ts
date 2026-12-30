import { startPvpRecovery } from '../commands/pvp.js';
import { ActivityType, Client } from 'discord.js';
import { logger } from '../utils/logger.js';
import { config } from '../config.js';
import { ensurePremiumSupportCategory, isPremiumSupportCategory } from '../services/premiumSupport.js';
import { createTicketPanel } from '../commands/ticket.js';
import { recoverRecentUnansweredTicketAi } from '../services/discordTicketAi.js';
import { backfillVictusAiKnowledge } from '../services/victusAiContext.js';
import { assignLinkedRole, syncAllRankRoles, syncLinkedRoles, syncRankRole } from '../utils/roles.js';
import { supabase } from '../services/supabase.js';
import { ComponentsV2 } from '../embeds/componentsV2.js';
import { NotificationTemplates } from '../embeds/notificationTemplates.js';
import type { NotificationType } from '../embeds/notificationTemplates.js';
import { sendAuditLog, sendNotificationDM } from '../utils/auditing.js';
import type { Event } from '../types/index.js';
import { registerApplicationCommands } from '../utils/registerCommands.js';
import { startUptimeHeartbeat } from '../services/uptimeHeartbeat.js';
import { startStatusAlerts } from '../services/statusAlerts.js';
import { startDashboardServer } from '../services/dashboardServer.js';
import { startGiveawayScheduler } from '../commands/giveaway.js';
import { updateServerStats } from '../commands/serverstats.js';
import { setGuildInvites, type CachedInvite } from '../services/inviteCache.js';
import { startLevelUpWorker } from '../services/levelUp.js';
import { restoreVoiceXpSessions } from './voiceStateUpdate.js';
import { syncEntitlementRoles } from '../services/entitlementRoles.js';
import { leaderboardService } from '../services/leaderboardService.js';
import { viralExpansionService } from '../services/viralExpansionService.js';
import { forumDirectoryService } from '../services/forumDirectoryService.js';
import { hubBridgeService } from '../services/hubBridgeService.js';
import { gtnService } from '../services/gtnService.js';
import { unscrambleService } from '../services/unscrambleService.js';
import { voiceAssistant } from '../services/voiceAssistant.js';
import { startTicketRetention } from '../services/ticketRetention.js';

let dmQueueProcessing = false;
let inviteCreditsProcessing = false;

/**
 * Seed the in-memory invite-use cache for every guild the bot is in. Requires
 * the bot to have Manage Server in each guild; failures are logged and skipped
 * so a single missing permission never blocks startup.
 */
async function seedInviteCache(client: Client<true>): Promise<void> {
    let seeded = 0;
    for (const guild of client.guilds.cache.values()) {
        try {
            const invites = await guild.invites.fetch();
            const snapshot = new Map<string, CachedInvite>();
            for (const invite of invites.values()) {
                snapshot.set(invite.code, {
                    uses: invite.uses ?? 0,
                    inviterId: invite.inviterId ?? invite.inviter?.id ?? null,
                });
            }
            setGuildInvites(guild.id, snapshot);
            seeded += snapshot.size;
        } catch (err) {
            logger.warn(`Invite cache: could not fetch invites for guild ${guild.id} (needs Manage Server): ${(err as Error).message}`);
        }
    }
    logger.info(`Invite cache seeded: ${seeded} invites across ${client.guilds.cache.size} guild(s)`);
}

/**
 * Pay out due invite credits (escrow settlement). For each PENDING credit whose
 * qualify_at has passed: verify the invitee is still a member and the inviter's
 * Victus account is linked, then grant the COINS via the CANONICAL Paymenter
 * rail (supabase.grantInviteCoins -> adjustPaymenterCredits currency=COINS) and
 * mark the row 'confirmed'. If the invitee already left, void it; if the inviter
 * is unlinked or the grant fails, the row stays 'pending' for the next pass.
 */
async function processInviteCredits(client: Client<true>): Promise<void> {
    if (!config.economy.invite.enabled) return;
    if (inviteCreditsProcessing || !supabase.isAvailable()) return;
    inviteCreditsProcessing = true;

    try {
        const due = await supabase.getDueInviteCredits(50);
        for (const credit of due) {
            try {
                const guild = client.guilds.cache.get(credit.guild_id);
                if (!guild) continue; // bot not in that guild right now; retry later

                // Invitee must still be a member.
                const member = await guild.members.fetch(credit.invitee_discord_id).catch(() => null);
                if (!member) {
                    await supabase.updateInviteCredit(credit.id, {
                        status: 'voided',
                        left_at: credit.left_at || new Date().toISOString(),
                    });
                    logger.info(`Invite credit VOIDED at payout: invitee ${credit.invitee_discord_id} no longer a member`);
                    continue;
                }

                // Inviter must have a linked Victus account. Re-resolve if we
                // did not have it when the credit was created.
                let inviterUserId = credit.inviter_user_id;
                if (!inviterUserId && credit.inviter_discord_id) {
                    const linked = await supabase.getLinkedAccount(credit.inviter_discord_id).catch(() => null);
                    inviterUserId = linked?.user_id ?? null;
                }
                if (!inviterUserId) {
                    logger.debug(`Invite credit ${credit.id}: inviter not linked yet; leaving pending`);
                    continue;
                }

                // Grant via the trusted Victus COINS rail (POST /api/victus/coins/grant).
                const ok = await supabase.grantInviteCoins(inviterUserId, credit.coins, credit.id);
                if (!ok) {
                    logger.warn(`Invite credit ${credit.id}: COINS grant failed; leaving pending for retry`);
                    continue;
                }

                await supabase.updateInviteCredit(credit.id, {
                    status: 'confirmed',
                    inviter_user_id: inviterUserId,
                    paid_at: new Date().toISOString(),
                });
                logger.info(`Invite credit CONFIRMED: +${credit.coins} COINS to inviter ${credit.inviter_discord_id} for ${credit.invitee_discord_id}`);

                // Best-effort DM to the inviter.
                if (credit.inviter_discord_id) {
                    const container = ComponentsV2.successContainer(
                        `+${credit.coins} COINS Earned`,
                        `Thanks for growing ${config.branding.name}! You earned **${credit.coins} COINS** because <@${credit.invitee_discord_id}> joined with your invite and stuck around.`
                    );
                    await sendNotificationDM(client, credit.inviter_discord_id, container, 'promotions').catch(() => {});
                }
            } catch (err) {
                logger.error(`processInviteCredits: error settling credit ${credit.id}:`, err);
            }
        }
    } catch (error) {
        logger.error('processInviteCredits failed:', error);
    } finally {
        inviteCreditsProcessing = false;
    }
}

let linkCreditsProcessing = false;

async function processPendingLinkRewards(client: Client<true>): Promise<void> {
    if (!config.economy.discordLink.enabled) return;
    if (!supabase.isAvailable()) return;
    if (linkCreditsProcessing) return;
    linkCreditsProcessing = true;
    try {
        // Find linked accounts that have not yet received their 100 COINS reward.
        // This repairs missed grants from Realtime downtime or the old polling path
        // that did not grant coins. The grant itself is idempotent.
        const { data, error } = await (supabase as any).client
            .from('discord_linked_accounts')
            .select('user_id, discord_id, created_at')
            .eq('coins_granted', false)
            .limit(50);
        if (error) {
            // Column may not exist on older DBs — ignore.
            if (!String(error.message || '').includes('coins_granted')) {
                logger.warn(`Link reward repair query failed: ${error.message}`);
            }
            return;
        }
        const rows = (data || []) as Array<{ user_id: string; discord_id: string }>;
        let grantedCount = 0;
        for (const row of rows) {
            if (!row.user_id || !row.discord_id) continue;
            // Skip if user left the guild (revoked logic will handle)
            // Realtime may have been unavailable when this account was linked.
            await assignLinkedRole(client, row.discord_id).catch(() => false);
            const granted = await supabase.grantDiscordLinkCoins({ user_id: row.user_id, discord_id: row.discord_id }).catch(() => false);
            if (granted) grantedCount++;
            // Small delay to avoid hammering Paymenter
            await new Promise((r) => setTimeout(r, 200));
        }
        if (grantedCount > 0) logger.info(`Link reward repair: granted ${grantedCount} of ${rows.length} pending reward(s)`);
    } catch (e) {
        logger.warn(`Link reward repair failed: ${(e as Error).message}`);
    } finally {
        linkCreditsProcessing = false;
    }
}

function buildNotificationContainer(job: any): any {
    const type: NotificationType | null = job.notification_type || null;
    const meta = job.metadata || {};

    switch (type) {
        case 'welcome':
            return NotificationTemplates.welcomeDM(meta.discord_username || 'User');
        case 'account_linked':
            return NotificationTemplates.accountLinkedDM(meta.discord_username || 'User');
        case 'invoice_due':
            return NotificationTemplates.invoiceDueDM(
                meta.invoice_id || '',
                meta.amount || '0.00',
                meta.currency || '$',
                meta.due_date || 'Unknown',
                config.branding.billing
            );
        case 'invoice_paid':
            return NotificationTemplates.invoicePaidDM(
                meta.invoice_id || '',
                meta.amount || '0.00',
                meta.currency || '$'
            );
        case 'server_created':
            return NotificationTemplates.serverCreatedDM(
                meta.server_name || 'Server',
                meta.server_type || 'Game Server',
                config.branding.panel
            );
        case 'server_installed':
            return NotificationTemplates.serverInstalledDM(
                meta.server_name || 'Server',
                config.branding.panel
            );
        case 'order_confirmed':
            return NotificationTemplates.orderConfirmedDM(
                meta.order_id || '',
                meta.product_name || 'Product',
                meta.amount || '0.00',
                meta.currency || '$'
            );
        case 'ticket_created':
            return NotificationTemplates.ticketCreatedDM(
                meta.ticket_id || '',
                meta.subject || 'Support Request'
            );
        case 'login_detected':
            return NotificationTemplates.loginDetectedDM(
                meta.ip || 'Unknown',
                meta.device || 'Unknown',
                meta.time || 'Unknown'
            );
        default:
            return ComponentsV2.adminDmContainer(job.subject, job.message, job.admin_email);
    }
}

async function processNotificationQueue(client: Client<true>) {
    if (dmQueueProcessing || !supabase.isAvailable()) return;
    dmQueueProcessing = true;

    try {
        const queuedMessages = await supabase.getPendingDiscordDms(10);
        for (const queued of queuedMessages) {
            const job = await supabase.claimDiscordDm(queued.id);
            if (!job) continue;

            try {
                const target = await client.users.fetch(job.discord_id).catch(() => null);
                if (!target) throw new Error(`Could not fetch Discord user ${job.discord_id}`);

                const container = buildNotificationContainer(job);

                await target.send({
                    components: [container],
                    flags: NotificationTemplates.IS_COMPONENTS_V2,
                });

                await supabase.markDiscordDmSent(job.id);
                logger.info(`Notification DM sent to ${target.tag} (${job.discord_id}) type=${job.notification_type || 'admin'}`);
            } catch (error) {
                const message = error instanceof Error ? error.message : 'Unknown Discord DM delivery failure';
                await supabase.markDiscordDmFailed(job.id, message);
                logger.warn(`Notification DM failed for ${job.discord_id}: ${message}`);
            }
        }
    } catch (error) {
        logger.error('Discord DM queue processor failed:', error);
    } finally {
        dmQueueProcessing = false;
    }
}

export const readyEvent: Event = {
    name: 'clientReady',
    once: true,
    async execute(client: Client<true>) {
        logger.info(`Logged in as ${client.user.tag}`);

        // Music-card fonts are optional. Do not load musicard during startup because
        // some Pterodactyl images do not ship the native canvas binding. The music
        // renderer already falls back to the text panel when a card is requested.
        logger.info(`Serving ${client.guilds.cache.size} guilds`);
        await startDashboardServer(client);
        startTicketRetention(client);
        startStatusAlerts(client);

        const ticketGuildId = config.bot.supportGuildId || config.discord.guildId;
        if (ticketGuildId) {
            setTimeout(() => {
                void backfillVictusAiKnowledge();
                setInterval(() => void backfillVictusAiKnowledge(), 60_000).unref?.();
            }, 30_000).unref?.();
            await ensurePremiumSupportCategory(ticketGuildId).catch((error) => {
                logger.error('Premium Support category setup failed:', error);
            });
            try {
                const settings = await supabase.getBotSettings(ticketGuildId);
                const categories = await supabase.getTicketCategories(ticketGuildId);
                if (settings?.ticket_panel_channel_id && categories.some(isPremiumSupportCategory)) {
                    const channel = await client.channels.fetch(settings.ticket_panel_channel_id).catch(() => null) as any;
                    if (channel?.isTextBased?.() && channel.messages?.fetch) {
                        const recent = await channel.messages.fetch({ limit: 100 });
                        const panelMessage = recent.find((message: any) => message.author.id === client.user.id &&
                            message.components?.some((component: any) => JSON.stringify(component.toJSON()).includes('ticket_category_select')));
                        const panel = createTicketPanel(categories);
                        if (panelMessage) {
                            await panelMessage.edit({ components: [panel], flags: ComponentsV2.IS_COMPONENTS_V2 });
                        } else {
                            await channel.send({ components: [panel], flags: ComponentsV2.IS_COMPONENTS_V2 });
                        }
                    }
                }
            } catch (error) {
                logger.warn('Could not refresh the public ticket panel:', error);
            }
            setTimeout(() => {
                recoverRecentUnansweredTicketAi(client, ticketGuildId).catch((error) => {
                    logger.warn('Could not resume recent unanswered ticket messages:', error);
                });
            }, 10_000).unref?.();
        }

        // Connect to the Lavalink music node now that the gateway is ready.
        try {
            await client.lavalink.init({ id: client.user.id, username: client.user.username });
            logger.info('🎵 Lavalink manager initialized');
        } catch (error) {
            logger.error('🎵 Lavalink init failed:', error);
        }

        if (config.bot.autoRegisterCommands) {
            await registerApplicationCommands('bot startup').catch((error) => {
                logger.error('Startup slash command sync failed:', error);
            });
        }

        await syncLinkedRoles(client);
        await syncAllRankRoles(client);
        restoreVoiceXpSessions(client);
        voiceAssistant.start(client).catch((error) => logger.error('Voice assistant startup failed:', error));
        startLevelUpWorker(client);

        // Retry recorded economy mutations, then mirror Paymenter's
        // authoritative COINS balance to local wallets.
        const reconcileCoins = (reason: string) => {
            if (!supabase.isAvailable()) return;
            supabase.reconcilePaymenterCoins(reason).catch((error) => {
                logger.error(`Paymenter COINS reconciliation failed (${reason}):`, error);
            });
        };
        setTimeout(() => reconcileCoins('startup repair'), 2 * 60 * 1000).unref?.();
        const coinReconciliationTimer = setInterval(() => reconcileCoins('periodic'), 24 * 60 * 60 * 1000);
        coinReconciliationTimer.unref?.();
        logger.info('Paymenter COINS reconciliation worker started (24h interval, paced billing reads)');

        await syncEntitlementRoles(client).catch((error) => {
            logger.error('Initial entitlement role sync failed:', error);
        });
        setInterval(() => {
            syncEntitlementRoles(client).catch((error) => logger.error('Entitlement role sync interval failed:', error));
        }, config.bot.entitlementSyncMinutes * 60 * 1000);

        logger.info('Setting up Supabase Realtime subscription...');
        supabase.subscribeToLinks(async (payload) => {
            logger.info('Realtime account link event received:', JSON.stringify(payload, null, 2));
            const { discord_id, discord_username } = payload.new;

            const roleSuccess = await assignLinkedRole(client, discord_id);
            const linked = await supabase.getLinkedAccount(discord_id).catch(() => null);
            const profile = linked ? await supabase.getUserProfile(linked.user_id).catch(() => null) : null;
            if (profile) {
                const { calculateLevel } = await import('../utils/vccrs.js');
                await syncRankRole(client, discord_id, calculateLevel(Number(profile.total_xp ?? 0))).catch(() => false);
            }

            await syncEntitlementRoles(client, discord_id).catch((error) => {
                logger.error(`Entitlement role sync failed after linking ${discord_id}:`, error);
            });

            // Discord link 100 COINS reward — grant immediately on link (idempotent).
            if (linked) {
                const granted = await supabase.grantDiscordLinkCoins(linked).catch((e) => {
                    logger.error(`grantDiscordLinkCoins failed for ${discord_id}:`, e);
                    return false;
                });
                if (granted) {
                    const coinsContainer = ComponentsV2.successContainer(
                        `+${config.economy.discordLink.amount} COINS Earned!`,
                        `Thanks for linking your Discord account! You earned **${config.economy.discordLink.amount} COINS**.\n\n` +
                        `⚠️ Do not leave our Discord server — if you leave, the ${config.economy.discordLink.amount} COINS will be deducted from your balance.`
                    );
                    await sendNotificationDM(client, discord_id, coinsContainer, 'promotions').catch(() => {});
                }
            }

            const dmContainer = NotificationTemplates.accountLinkedDM(discord_username || 'User');
            await sendNotificationDM(client, discord_id, dmContainer, 'security');

            const supportGuildId = config.bot.supportGuildId;
            if (supportGuildId) {
                await sendAuditLog(
                    client,
                    supportGuildId,
                    'Account Linked (Realtime)',
                    `User ID: \`${discord_id}\`\n` +
                    `Discord: **${discord_username || 'Unknown'}**\n` +
                    `Status: ${roleSuccess ? 'Role assigned' : 'User not in server or role missing'}\n` +
                    `Action: Linked via website`,
                    ComponentsV2.Accents.success
                );
            }
        });

        // Keep the Uptime Kuma "Discord Bot" push monitor green.
        startUptimeHeartbeat(client);

        // Start background giveaway ends_at checks scheduler
        startGiveawayScheduler(client);

        // Invite -> COINS escrow: seed the invite cache and start the payout
        // scheduler. Entirely inert unless DISCORD_INVITE_COINS_ENABLED=true.
        if (config.economy.invite.enabled) {
            await seedInviteCache(client);
            await processInviteCredits(client);
            setInterval(() => {
                processInviteCredits(client).catch((error) => logger.error('Invite credits interval failed:', error));
            }, 60_000);
            logger.info('Invite COINS escrow scheduler started (60s interval)');
        } else {
            logger.info('Invite COINS escrow disabled (set DISCORD_INVITE_COINS_ENABLED=true to enable)');
        }

        // Discord link 100 COINS repair: grant any linked accounts that missed
        // their reward due to Realtime downtime or the old polling path.
        if (config.economy.discordLink.enabled) {
            await processPendingLinkRewards(client).catch(() => {});
            setInterval(() => {
                processPendingLinkRewards(client).catch((error) => logger.error('Link reward repair interval failed:', error));
            }, 5 * 60 * 1000);
            logger.info('Link COINS repair scheduler started (5m interval)');
        }

        // Server Stats Auto-Updater
        const runServerStats = async () => {
            for (const guild of client.guilds.cache.values()) {
                await updateServerStats(guild).catch(() => {});
            }
        };
        await runServerStats();
        setInterval(runServerStats, 5 * 60 * 1000);

        // Live Leaderboard Auto-Updater (every 1 minute)
        await leaderboardService.updateAllLeaderboards(client).catch((err) => logger.error('Initial leaderboard update error:', err));
        setInterval(() => {
            leaderboardService.updateAllLeaderboards(client).catch((err) => logger.error('Leaderboard 1-minute update error:', err));
        }, 60_000);
        logger.info('Live Leaderboard 1-minute auto-update scheduler started');

        // Viral Expansion Engine initialization
        viralExpansionService.init(client);
        startPvpRecovery(client);

        // Live Minecraft Server Discovery Forum Directory initialization
        forumDirectoryService.start(client);

        // Main Hub Minecraft <-> Discord Chat & Join/Leave Bridge
        await hubBridgeService.start(client).catch((err) => logger.error('Failed to start hubBridgeService:', err));

        // Restore automated GTN & Unscramble game timers across all guilds
        const restoreMinigames = async () => {
            await gtnService.init(client).catch((err) => logger.error('Failed to restore GTN auto games:', err));
            await unscrambleService.init(client).catch((err) => logger.error('Failed to restore Unscramble auto games:', err));
        };
        await restoreMinigames();
        // Retry restoration periodically so temporary database/channel failures at
        // startup do not permanently leave enabled minigames stopped.
        const minigameRecoveryTimer = setInterval(() => {
            void restoreMinigames();
        }, 60_000);
        minigameRecoveryTimer.unref?.();

        await processNotificationQueue(client);
        setInterval(() => {
            processNotificationQueue(client).catch((error) => logger.error('DM queue interval failed:', error));
        }, 15000);
        client.user.setPresence({
            status: 'online',
            activities: [
                {
                    name: `${config.branding.name} | victuscloud.com/bot`,
                    type: ActivityType.Watching,
                },
            ],
        });

        const activities = [
            { name: `${config.branding.name} | victuscloud.com/bot`, type: ActivityType.Watching },
            { name: '/mine | /fish | RPG COINS', type: ActivityType.Playing },
            { name: 'Cross-Server World Bosses', type: ActivityType.Competing },
            { name: '/link to connect Victus account', type: ActivityType.Playing },
        ];

        let i = 0;
        setInterval(() => {
            client.user.setActivity(activities[i].name, { type: activities[i].type as ActivityType });
            i = (i + 1) % activities.length;
        }, 30000);
    },

};
