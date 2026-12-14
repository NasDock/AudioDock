import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@soundx/db';

type SqliteColumnInfo = {
  name: string;
};

@Injectable()
export class DatabaseSchemaService implements OnModuleInit {
  private readonly logger = new Logger(DatabaseSchemaService.name);
  private readonly prisma: PrismaClient;
  private ensurePromise: Promise<void> | null = null;

  constructor() {
    this.prisma = new PrismaClient();
  }

  async onModuleInit() {
    await this.ensureTrackSortColumns();
    await this.ensurePlayEventTable();
    await this.ensureTrackRhythmTable();
  }

  /**
   * 兜底创建 TrackRhythm 表（动感光晕节奏包络缓存）。
   * 纯缓存表，丢了也只是重新生成，但缺表会让接口 500，幂等建一下。
   */
  async ensureTrackRhythmTable() {
    try {
      const rows = await this.prisma.$queryRawUnsafe<SqliteColumnInfo[]>(
        'PRAGMA table_info("TrackRhythm")',
      );
      if (Array.isArray(rows) && rows.length > 0) {
        return;
      }

      this.logger.warn(
        'TrackRhythm table is missing in SQLite. Creating it for compatibility...',
      );
      await this.prisma.$executeRawUnsafe(
        `CREATE TABLE IF NOT EXISTS "TrackRhythm" (
          "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
          "key" TEXT NOT NULL,
          "intervalMs" INTEGER NOT NULL DEFAULT 50,
          "bands" INTEGER NOT NULL DEFAULT 8,
          "durationMs" INTEGER NOT NULL DEFAULT 0,
          "frames" TEXT NOT NULL,
          "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
      );
      await this.prisma.$executeRawUnsafe(
        `CREATE UNIQUE INDEX IF NOT EXISTS "TrackRhythm_key_key" ON "TrackRhythm"("key")`,
      );
      this.logger.log('Created missing table TrackRhythm');
    } catch (error) {
      this.logger.error(`确保 TrackRhythm 表存在时失败: ${error}`);
    }
  }

  /**
   * 兜底创建 PlayEvent 表。
   *
   * 播放事件是年度报告的唯一数据源，**不能因为部署时忘了跑 prisma migrate deploy
   * 就整批写入失败**（这正是 2026 年 1-10 月历史全丢的教训）。这里做幂等兜底：
   * 表已存在则什么都不做，不存在就按 migration 的等价结构建出来。
   */
  async ensurePlayEventTable() {
    try {
      const rows = await this.prisma.$queryRawUnsafe<SqliteColumnInfo[]>(
        'PRAGMA table_info("PlayEvent")',
      );
      if (Array.isArray(rows) && rows.length > 0) {
        return;
      }

      this.logger.warn(
        'PlayEvent table is missing in SQLite. Creating it for compatibility...',
      );

      const statements = [
        `CREATE TABLE IF NOT EXISTS "PlayEvent" (
          "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
          "userId" INTEGER NOT NULL,
          "eventUuid" TEXT NOT NULL,
          "trackId" INTEGER,
          "albumId" INTEGER,
          "artistId" INTEGER,
          "trackName" TEXT NOT NULL DEFAULT '',
          "artistName" TEXT,
          "albumName" TEXT,
          "trackType" TEXT NOT NULL DEFAULT 'MUSIC',
          "duration" INTEGER,
          "cover" TEXT,
          "playedMs" INTEGER NOT NULL DEFAULT 0,
          "startedAt" DATETIME NOT NULL,
          "endedAt" DATETIME NOT NULL,
          "progressStart" INTEGER NOT NULL DEFAULT 0,
          "progressEnd" INTEGER NOT NULL DEFAULT 0,
          "completed" BOOLEAN NOT NULL DEFAULT false,
          "deviceId" INTEGER,
          "deviceName" TEXT,
          "platform" TEXT,
          "clientType" TEXT,
          "source" TEXT NOT NULL DEFAULT 'audiodock',
          "isSyncMode" BOOLEAN NOT NULL DEFAULT false,
          "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE UNIQUE INDEX IF NOT EXISTS "PlayEvent_userId_eventUuid_key" ON "PlayEvent"("userId", "eventUuid")`,
        `CREATE INDEX IF NOT EXISTS "PlayEvent_userId_startedAt_idx" ON "PlayEvent"("userId", "startedAt")`,
        `CREATE INDEX IF NOT EXISTS "PlayEvent_userId_trackId_startedAt_idx" ON "PlayEvent"("userId", "trackId", "startedAt")`,
        `CREATE INDEX IF NOT EXISTS "PlayEvent_userId_albumId_idx" ON "PlayEvent"("userId", "albumId")`,
        `CREATE INDEX IF NOT EXISTS "PlayEvent_userId_artistId_idx" ON "PlayEvent"("userId", "artistId")`,
      ];

      for (const sql of statements) {
        await this.prisma.$executeRawUnsafe(sql);
      }

      this.logger.log('Created missing table PlayEvent');
    } catch (error) {
      // 兜底失败不能拖垮整个服务启动，只记日志（此时上报会失败，stats 可观测）
      this.logger.error(`确保 PlayEvent 表存在时失败: ${error}`);
    }
  }

  async ensureTrackSortColumns() {
    if (!this.ensurePromise) {
      this.ensurePromise = this.ensureTrackSortColumnsInternal().catch((error) => {
        this.ensurePromise = null;
        throw error;
      });
    }

    return this.ensurePromise;
  }

  private async ensureTrackSortColumnsInternal() {
    const rows = await this.prisma.$queryRawUnsafe<SqliteColumnInfo[]>(
      'PRAGMA table_info("Track")',
    );
    const existingColumns = new Set(rows.map((row) => row.name));

    const requiredColumns: Array<{ name: string; sql: string }> = [
      { name: 'fileName', sql: 'ALTER TABLE "Track" ADD COLUMN "fileName" TEXT' },
      { name: 'relativePath', sql: 'ALTER TABLE "Track" ADD COLUMN "relativePath" TEXT' },
      { name: 'fileCreatedAt', sql: 'ALTER TABLE "Track" ADD COLUMN "fileCreatedAt" DATETIME' },
      { name: 'scanOrder', sql: 'ALTER TABLE "Track" ADD COLUMN "scanOrder" INTEGER' },
    ];

    for (const column of requiredColumns) {
      if (existingColumns.has(column.name)) {
        continue;
      }

      this.logger.warn(`Track.${column.name} is missing in SQLite. Applying compatibility ALTER TABLE...`);
      await this.prisma.$executeRawUnsafe(column.sql);
      this.logger.log(`Added missing column Track.${column.name}`);
    }
  }
}
