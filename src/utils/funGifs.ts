export type FunGifAction = 'slap' | 'punch' | 'murder' | 'kiss' | 'marry';

const OTAKU_REACTIONS: Record<FunGifAction, readonly string[]> = {
    slap: ['slap', 'smack'],
    punch: ['punch', 'brofist'],
    murder: ['evillaugh', 'punch', 'mad'],
    kiss: ['kiss', 'airkiss'],
    marry: ['love', 'celebrate', 'handhold'],
};

const FALLBACK_GIFS: Record<FunGifAction, readonly string[]> = {
    slap: [
        'https://media.tenor.com/1Oj6Q5IELpsAAAAM/slap-slap-you.gif',
        'https://cdn.otakugifs.xyz/gifs/slap/83850d2e7434d541.gif',
        'https://cdn.otakugifs.xyz/gifs/slap/756d7b12e16fbb1d.gif',
        'https://cdn.otakugifs.xyz/gifs/slap/a51d5c14f73d4c4f.gif',
        'https://cdn.otakugifs.xyz/gifs/slap/bb9bdfcbd5c606f7.gif',
    ],
    punch: [
        'https://media.tenor.com/zAwXEzKFbNAAAAAM/pov-boxing.gif',
        'https://cdn.otakugifs.xyz/gifs/punch/6a071f4273b6c06d.gif',
        'https://cdn.otakugifs.xyz/gifs/punch/lQbYrpwHpz.gif',
        'https://cdn.otakugifs.xyz/gifs/punch/UAru8Vy4rnU5.gif',
        'https://cdn.otakugifs.xyz/gifs/punch/7iu27NtD3W57.gif',
    ],
    murder: [
        'https://media.tenor.com/4hnZARzmLiIAAAAM/murder-wednesday-addams.gif',
        'https://cdn.otakugifs.xyz/gifs/evillaugh/UIYZQljLPY.gif',
        'https://cdn.otakugifs.xyz/gifs/evillaugh/3c28657dd62b854f.gif',
        'https://cdn.otakugifs.xyz/gifs/evillaugh/0a4892b009105b37.gif',
        'https://cdn.otakugifs.xyz/gifs/evillaugh/b6931cac5154e979.gif',
    ],
    kiss: [
        'https://media.tenor.com/LH2g7V4-H4kAAAAM/kiss-lip-kiss.gif',
        'https://cdn.otakugifs.xyz/gifs/kiss/15a312f23dec92ab.gif',
        'https://cdn.otakugifs.xyz/gifs/kiss/e5ba4cf1044a70a5.gif',
        'https://cdn.otakugifs.xyz/gifs/kiss/a2cff2325e17c674.gif',
        'https://cdn.otakugifs.xyz/gifs/kiss/cc21567435858305.gif',
    ],
    marry: [
        'https://media.tenor.com/zE0-_uPbq2sAAAAM/wedding-jitesh.gif',
        'https://cdn.otakugifs.xyz/gifs/love/9d47a61cc07ae787.gif',
        'https://cdn.otakugifs.xyz/gifs/love/1ed4f2f87c10680b.gif',
        'https://cdn.otakugifs.xyz/gifs/love/3f68669bea688d61.gif',
        'https://cdn.otakugifs.xyz/gifs/celebrate/a4cee6028f5fec0e.gif',
        'https://cdn.otakugifs.xyz/gifs/celebrate/2250bd2042d3a838.gif',
    ],
};

const MAX_RECENT_PER_ACTION = 6;
const recentByAction = new Map<FunGifAction, string[]>();

function rememberGif(action: FunGifAction, url: string): void {
    const list = recentByAction.get(action) ?? [];
    list.push(url);
    if (list.length > MAX_RECENT_PER_ACTION) {
        list.splice(0, list.length - MAX_RECENT_PER_ACTION);
    }
    recentByAction.set(action, list);
}

function pickRandom<T>(items: readonly T[]): T {
    return items[Math.floor(Math.random() * items.length)];
}

async function fetchLiveReactionGif(reaction: string): Promise<string | null> {
    try {
        const res = await fetch(`https://api.otakugifs.xyz/gif?reaction=${encodeURIComponent(reaction)}`, {
            signal: AbortSignal.timeout(1200),
        });
        if (!res.ok) return null;
        const data = (await res.json()) as { url?: string };
        return typeof data?.url === 'string' && data.url.startsWith('http') ? data.url : null;
    } catch {
        return null;
    }
}

/**
 * Return a GIF URL for a fun command action that avoids repeating recent GIFs.
 */
export async function getRandomFunGif(action: FunGifAction): Promise<string> {
    const recent = recentByAction.get(action) ?? [];
    const lastUrl = recent[recent.length - 1];
    const reactions = OTAKU_REACTIONS[action];

    // Try up to 2 fast live fetches to get a fresh GIF not in recent history.
    for (let attempt = 0; attempt < 2; attempt++) {
        const reaction = pickRandom(reactions);
        const liveUrl = await fetchLiveReactionGif(reaction);
        if (liveUrl && !recent.includes(liveUrl)) {
            rememberGif(action, liveUrl);
            return liveUrl;
        }
    }

    // Fallback to curated multi-GIF pool, strictly excluding recent/last URL.
    const pool = FALLBACK_GIFS[action];
    const unseen = pool.filter((u) => !recent.includes(u));
    const candidates = unseen.length > 0 ? unseen : pool.filter((u) => u !== lastUrl);
    const chosen = pickRandom(candidates.length > 0 ? candidates : pool);
    rememberGif(action, chosen);
    return chosen;
}
