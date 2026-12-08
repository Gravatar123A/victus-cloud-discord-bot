// Pure helpers for the reputation system. Deliberately free of any runtime or
// config imports so they can be unit-tested without booting the bot (the bot's
// config module exits the process when required env vars are absent).
export const DEFAULT_HELP_KEYWORDS = [
    'thanks', 'thank you', 'thankyou', 'thank u', 'thx', 'thnx', 'ty', 'tysm', 'tyvm',
    'appreciate it', 'really appreciate', 'much appreciated', 'appreciate',
    'cheers', 'that worked', 'it worked', 'this worked', 'worked perfectly',
    'helpful', 'very helpful', 'super helpful', 'that helped', 'you helped',
    'solved it', 'solved', 'fixed it', 'fixed', 'life saver', 'lifesaver',
    'legend', 'goat', 'godsend', 'you are the best', 'ur the best', 'you are amazing',
    'goated', 'big thanks', 'many thanks', 'saved me', 'you saved me', 'respect',
    'ur a legend', 'youre a legend', 'absolute legend', 'thanks a lot', 'thanks alot',
];
const MENTION_OR_EMOJI_RE = /<@[!&]?\d+>|<#\d+>|<a?:\w+:\d+>|:\w+:/g;
/** Lowercases, strips mentions/custom emoji and punctuation for matching. */
export function normalizeForMatching(content) {
    return (content || '')
        .toLowerCase()
        .replace(MENTION_OR_EMOJI_RE, ' ')
        .replace(/[^\p{L}\p{N}\s']/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}
function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
/**
 * True when a message reads as gratitude / a thank-you for help. Single-word
 * keywords match on word boundaries so "ty" does not match "party"; multi-word
 * keywords match as a substring of the normalized text.
 */
export function containsGratitude(content, keywords = DEFAULT_HELP_KEYWORDS) {
    const text = normalizeForMatching(content);
    if (!text)
        return false;
    for (const keyword of keywords) {
        const k = keyword.toLowerCase().trim();
        if (!k)
            continue;
        if (k.includes(' ')) {
            if (text.includes(k))
                return true;
        }
        else if (new RegExp(`(^|\\s)${escapeRegExp(k)}($|\\s)`).test(text)) {
            return true;
        }
    }
    return false;
}
/** Number of timestamps within [now - windowMs, now]. */
export function countWithin(timestamps, now, windowMs) {
    const cutoff = now - windowMs;
    let count = 0;
    for (const t of timestamps)
        if (t >= cutoff && t <= now)
            count++;
    return count;
}
/**
 * Decide whether sustained messaging should earn a conversation rep. Pure: the
 * caller supplies the member's recent activity timestamps and last award time.
 */
export function conversationWorthRep(state, now, opts) {
    if (opts.messages <= 0 || opts.windowMs <= 0)
        return false;
    if (state.lastAwardAt && now - state.lastAwardAt < opts.cooldownMs)
        return false;
    return countWithin(state.timestamps, now, opts.windowMs) >= opts.messages;
}
/** Prune timestamps older than window*2 so memory stays bounded. */
export function pruneTimestamps(timestamps, now, windowMs) {
    const cutoff = now - windowMs * 2;
    return timestamps.filter((t) => t >= cutoff);
}
