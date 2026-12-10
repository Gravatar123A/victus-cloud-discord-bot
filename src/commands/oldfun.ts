import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import type { Command } from '../types/index.js';
import { ComponentsV2 } from '../embeds/componentsV2.js';
import { logger } from '../utils/logger.js';

// Re-export the existing implementations so the command catalog still
// owns them as individual Command objects.

export { slapCommand } from './slap.js';
export { punchCommand } from './punch.js';
export { kissCommand } from './kiss.js';
export { murderCommand } from './murder.js';
export { marryCommand } from './marry.js';
