-- CreateTable: 播放事件（append-only，年度报告唯一可信数据源）
-- 刻意不建任何外键：媒体库 purge / 删曲目 / 删专辑 / 删艺术家 / 设备清理都不会连带删除本表。
CREATE TABLE "PlayEvent" (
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
);

-- CreateIndex: 幂等去重（同一用户同一事件只落一行）
CREATE UNIQUE INDEX "PlayEvent_userId_eventUuid_key" ON "PlayEvent"("userId", "eventUuid");

-- CreateIndex: 年度聚合主索引
CREATE INDEX "PlayEvent_userId_startedAt_idx" ON "PlayEvent"("userId", "startedAt");

-- CreateIndex: 单曲维度
CREATE INDEX "PlayEvent_userId_trackId_startedAt_idx" ON "PlayEvent"("userId", "trackId", "startedAt");

-- CreateIndex: 专辑维度
CREATE INDEX "PlayEvent_userId_albumId_idx" ON "PlayEvent"("userId", "albumId");

-- CreateIndex: 艺术家维度
CREATE INDEX "PlayEvent_userId_artistId_idx" ON "PlayEvent"("userId", "artistId");
