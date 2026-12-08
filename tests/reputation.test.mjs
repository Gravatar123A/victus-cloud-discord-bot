import assert from 'node:assert/strict';
import test from 'node:test';
import {
    containsGratitude,
    countWithin,
    conversationWorthRep,
    pruneTimestamps,
    normalizeForMatching,
    DEFAULT_HELP_KEYWORDS,
} from '../dist/utils/reputationText.js';

test('containsGratitude detects common thank-you phrasings', () => {
    const positives = [
        'thanks!',
        'Thank you so much',
        'ty',
        'tysm bro',
        'thx, that worked',
        'this worked perfectly',
        'really appreciate it',
        'you are a legend',
        'fixed it, cheers',
        'big thanks for the help',
    ];
    for (const phrase of positives) {
        assert.equal(containsGratitude(phrase), true, `should detect gratitude: "${phrase}"`);
    }
});

test('containsGratitude ignores non-gratitude messages and partial words', () => {
    const negatives = [
        'hi how are you',
        'this is broken',
        'can someone help me',
        'I have no idea what is going on',
        'ok',
        'when will my server start',
    ];
    for (const phrase of negatives) {
        assert.equal(containsGratitude(phrase), false, `should NOT detect gratitude: "${phrase}"`);
    }
    // Word-boundary rule: "ty" matches alone but must not match inside "party".
    assert.equal(containsGratitude('party'), false);
    assert.equal(containsGratitude('ty'), true);
});

test('containsGratitude strips mentions and custom emoji before matching', () => {
    assert.equal(normalizeForMatching('<@123456789> thanks <:victus:999>'), 'thanks');
    assert.equal(containsGratitude('<@123> ty!'), true);
});

test('containsGratitude honours a custom keyword list', () => {
    assert.equal(containsGratitude('you are a wizard', ['wizard']), true);
    assert.equal(containsGratitude('you are a wizard'), false);
    assert.ok(DEFAULT_HELP_KEYWORDS.includes('appreciate'));
});

test('countWithin counts timestamps inside the rolling window only', () => {
    const now = 1_000_000;
    const windowMs = 60_000;
    const timestamps = [now - 90_000, now - 30_000, now - 1_000, now];
    assert.equal(countWithin(timestamps, now, windowMs), 3);
    assert.equal(countWithin([], now, windowMs), 0);
});

test('conversationWorthRep requires a full burst and respects cooldown', () => {
    const now = 10_000_000;
    const opts = { messages: 3, windowMs: 60_000, cooldownMs: 120_000 };

    // Not enough recent messages yet.
    assert.equal(conversationWorthRep({ timestamps: [now - 1_000, now - 2_000], lastAwardAt: 0 }, now, opts), false);

    // Enough recent messages → earns a rep.
    assert.equal(
        conversationWorthRep({ timestamps: [now - 1_000, now - 2_000, now - 3_000], lastAwardAt: 0 }, now, opts),
        true,
    );

    // Same burst but still inside cooldown → suppressed.
    assert.equal(
        conversationWorthRep({ timestamps: [now - 1_000, now - 2_000, now - 3_000], lastAwardAt: now - 60_000 }, now, opts),
        false,
    );

    // Messages outside the window do not count.
    assert.equal(
        conversationWorthRep({ timestamps: [now - 200_000, now - 201_000, now - 202_000], lastAwardAt: 0 }, now, opts),
        false,
    );
});

test('pruneTimestamps drops stale entries', () => {
    const now = 1_000_000;
    const windowMs = 10_000;
    const kept = pruneTimestamps([now - 1_000, now - 50_000, now - 100_000], now, windowMs);
    assert.deepEqual(kept, [now - 1_000]);
});
