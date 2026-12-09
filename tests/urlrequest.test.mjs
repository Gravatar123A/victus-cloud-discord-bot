import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { buildUrlRequestGuide, urlRequestCommand } from '../dist/commands/urlrequest.js';

test('/urlrequest is a staff-only guild command with an attached visual guide', async () => {
    assert.equal(urlRequestCommand.adminOnly, true);
    assert.equal(urlRequestCommand.data.toJSON().name, 'urlrequest');

    const guide = buildUrlRequestGuide();
    const guideJson = JSON.stringify(guide.components[0].toJSON());
    assert.match(guideJson, /private support ticket/);
    assert.match(guideJson, /your-server-id/);
    assert.match(guideJson, /attachment:\/\/urlrequest-panel\.png/);
    assert.match(guideJson, /https:\/\/control\.victuscloud\.com\//);
    assert.equal(guide.files[0].name, 'urlrequest-panel.png');
    assert.deepEqual([...await readFile(guide.files[0].attachment)].slice(0, 8), [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.deepEqual(guide.allowedMentions.parse, []);

    let reply;
    await urlRequestCommand.execute({ reply: async (payload) => { reply = payload; } });
    assert.match(JSON.stringify(reply.components[0].toJSON()), /Where to find your server URL/);
    assert.equal(reply.flags, 1 << 15);
});
