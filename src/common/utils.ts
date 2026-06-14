import { v4 as uuidv4 } from 'uuid';
import dayjs from 'dayjs';
import crypto from 'crypto';
import { Timestamp } from '../types/enums';

export function generateId(prefix = ''): string {
  return `${prefix}${uuidv4().replace(/-/g, '')}`;
}

export function generateDrawId(): string {
  return generateId('D');
}

export function generateDeliveryTaskId(): string {
  return generateId('T');
}

export function now(): Timestamp {
  return Date.now();
}

export function todayStr(): string {
  return dayjs().format('YYYY-MM-DD');
}

export function formatDate(ts: Timestamp, format = 'YYYY-MM-DD HH:mm:ss'): string {
  return dayjs(ts).format(format);
}

export function isInTimeRange(start: Timestamp, end: Timestamp, ts = now()): boolean {
  return ts >= start && ts <= end;
}

export function getCurrentTimeSlot<T extends { startTime: Timestamp; endTime: Timestamp }>(
  slots: T[],
  ts = now()
): T | undefined {
  return slots.find((s) => isInTimeRange(s.startTime, s.endTime, ts));
}

export function hashString(str: string): string {
  return crypto.createHash('md5').update(str).digest('hex');
}

export function weightedRandomPick<T extends { weight: number }>(items: T[]): T | null {
  const totalWeight = items.reduce((sum, item) => sum + item.weight, 0);
  if (totalWeight <= 0) return null;

  let random = Math.random() * totalWeight;
  for (const item of items) {
    random -= item.weight;
    if (random <= 0) return item;
  }
  return items[items.length - 1] || null;
}

export function probabilityBasedPick<T extends { probability: number; remainingStock?: number }>(
  items: T[],
  notWonProbability = 0
): { item: T | null; isNotWon: boolean } {
  const availableItems = items.filter((i) => i.remainingStock === undefined || i.remainingStock > 0);
  const totalPrizeProb = availableItems.reduce((sum, i) => sum + i.probability, 0);
  const totalProb = totalPrizeProb + notWonProbability;

  if (totalProb <= 0) return { item: null, isNotWon: true };

  const random = Math.random() * totalProb;
  let cumulative = 0;

  for (const item of availableItems) {
    cumulative += item.probability;
    if (random <= cumulative) return { item, isNotWon: false };
  }

  return { item: null, isNotWon: true };
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function safeJsonParse<T = unknown>(str: string | null, fallback: T): T {
  if (!str) return fallback;
  try {
    return JSON.parse(str) as T;
  } catch {
    return fallback;
  }
}

export function maskUserId(userId: string): string {
  if (userId.length <= 4) return userId;
  return `${userId.slice(0, 2)}****${userId.slice(-2)}`;
}

export function getDisplayName(userId: string): string {
  return `用户${maskUserId(userId)}`;
}

export function hashCode(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash |= 0;
  }
  return Math.abs(hash);
}
