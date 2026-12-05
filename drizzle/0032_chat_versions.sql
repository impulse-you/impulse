CREATE TABLE "chat_versions" (
	"owner" text NOT NULL,
	"thread" text NOT NULL,
	"v" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "chat_versions_pkey" PRIMARY KEY("owner","thread")
);
