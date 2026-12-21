-- CreateTable
CREATE TABLE "Project" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL
);

-- CreateTable
CREATE TABLE "Item" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "title" TEXT,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Item_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Artifact" (
    "itemId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "theme" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "approvedAt" DATETIME,

    PRIMARY KEY ("itemId", "type", "theme"),
    CONSTRAINT "Artifact_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "Item" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AgentSession" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "itemId" TEXT NOT NULL,
    "theme" TEXT NOT NULL,
    "env" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "model" TEXT,
    "tokens" INTEGER NOT NULL DEFAULT 0,
    "steps" JSONB NOT NULL DEFAULT [],
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" DATETIME,
    "finishedAt" DATETIME,
    "error" TEXT,
    CONSTRAINT "AgentSession_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "Item" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Run" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "env" TEXT NOT NULL,
    "theme" TEXT NOT NULL,
    "browsers" JSONB NOT NULL,
    "itemIds" JSONB NOT NULL,
    "headed" BOOLEAN NOT NULL,
    "status" TEXT NOT NULL,
    "summary" JSONB,
    "error" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" DATETIME,
    "finishedAt" DATETIME
);

-- CreateTable
CREATE TABLE "TestResult" (
    "runId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "browser" TEXT NOT NULL,
    "theme" TEXT NOT NULL,
    "checkId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "details" JSONB NOT NULL,

    PRIMARY KEY ("runId", "itemId", "browser", "theme", "checkId"),
    CONSTRAINT "TestResult_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TcResult" (
    "runId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "browser" TEXT NOT NULL,
    "theme" TEXT NOT NULL,
    "tcId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "details" JSONB NOT NULL,

    PRIMARY KEY ("runId", "itemId", "browser", "theme", "tcId"),
    CONSTRAINT "TcResult_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "AgentSession_itemId_createdAt_idx" ON "AgentSession"("itemId", "createdAt");

-- CreateIndex
CREATE INDEX "Run_createdAt_idx" ON "Run"("createdAt");

-- CreateIndex
CREATE INDEX "TcResult_itemId_theme_idx" ON "TcResult"("itemId", "theme");
