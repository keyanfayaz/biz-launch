CREATE TABLE `analyses` (
	`id` text PRIMARY KEY NOT NULL,
	`type` text NOT NULL,
	`base_business_id` text NOT NULL,
	`params` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`progress` text DEFAULT '{"step":"queued","pct":0}' NOT NULL,
	`stats` text,
	`error` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`finished_at` integer,
	FOREIGN KEY (`base_business_id`) REFERENCES `businesses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `analysis_matches` (
	`analysis_id` text NOT NULL,
	`business_id` text NOT NULL,
	`score` real NOT NULL,
	`breakdown` text NOT NULL,
	`match_type` text NOT NULL,
	`distance_m` real NOT NULL,
	PRIMARY KEY(`analysis_id`, `business_id`),
	FOREIGN KEY (`analysis_id`) REFERENCES `analyses`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`business_id`) REFERENCES `businesses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `api_usage` (
	`id` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`operation` text NOT NULL,
	`credits` real DEFAULT 0 NOT NULL,
	`calls` integer DEFAULT 1 NOT NULL,
	`model` text,
	`input_tokens` integer DEFAULT 0 NOT NULL,
	`output_tokens` integer DEFAULT 0 NOT NULL,
	`cache_read_tokens` integer DEFAULT 0 NOT NULL,
	`cache_write_tokens` integer DEFAULT 0 NOT NULL,
	`cost_usd` real DEFAULT 0 NOT NULL,
	`ref` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `api_usage_provider_created` ON `api_usage` (`provider`,`created_at`);--> statement-breakpoint
CREATE TABLE `areas` (
	`id` text PRIMARY KEY NOT NULL,
	`label` text NOT NULL,
	`lat` real NOT NULL,
	`lng` real NOT NULL,
	`radius_m` real NOT NULL,
	`last_ingest` text DEFAULT '{}' NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `business_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`business_id` text NOT NULL,
	`source` text NOT NULL,
	`source_id` text NOT NULL,
	`raw` text,
	`fetched_at` integer NOT NULL,
	`expires_at` integer,
	FOREIGN KEY (`business_id`) REFERENCES `businesses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `business_sources_source_id` ON `business_sources` (`source`,`source_id`);--> statement-breakpoint
CREATE INDEX `business_sources_business` ON `business_sources` (`business_id`);--> statement-breakpoint
CREATE TABLE `business_tags` (
	`business_id` text NOT NULL,
	`tag_id` text NOT NULL,
	`confidence` real DEFAULT 1 NOT NULL,
	`tier` text NOT NULL,
	PRIMARY KEY(`business_id`, `tag_id`),
	FOREIGN KEY (`business_id`) REFERENCES `businesses`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`tag_id`) REFERENCES `tags`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `business_tags_tag` ON `business_tags` (`tag_id`);--> statement-breakpoint
CREATE TABLE `businesses` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`name_norm` text NOT NULL,
	`lat` real NOT NULL,
	`lng` real NOT NULL,
	`coords_source` text NOT NULL,
	`coords_expires_at` integer,
	`address` text,
	`city` text,
	`region` text,
	`postcode` text,
	`country` text,
	`website_url` text,
	`website_domain` text,
	`phone` text,
	`primary_category` text,
	`categories` text DEFAULT '[]' NOT NULL,
	`naics` text,
	`brand` text,
	`is_chain` integer DEFAULT false NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`profile_tier` text DEFAULT 'light' NOT NULL,
	`is_mine` integer DEFAULT false NOT NULL,
	`google_place_id` text,
	`last_seen_at` integer,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `businesses_lat_lng` ON `businesses` (`lat`,`lng`);--> statement-breakpoint
CREATE INDEX `businesses_domain` ON `businesses` (`website_domain`);--> statement-breakpoint
CREATE INDEX `businesses_phone` ON `businesses` (`phone`);--> statement-breakpoint
CREATE INDEX `businesses_naics` ON `businesses` (`naics`);--> statement-breakpoint
CREATE UNIQUE INDEX `businesses_google_place` ON `businesses` (`google_place_id`);--> statement-breakpoint
CREATE TABLE `evidence` (
	`id` text PRIMARY KEY NOT NULL,
	`business_id` text,
	`analysis_id` text,
	`url` text NOT NULL,
	`title` text,
	`content` text NOT NULL,
	`kind` text NOT NULL,
	`published_date` text,
	`fetched_at` integer NOT NULL,
	FOREIGN KEY (`business_id`) REFERENCES `businesses`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`analysis_id`) REFERENCES `analyses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `evidence_business` ON `evidence` (`business_id`);--> statement-breakpoint
CREATE INDEX `evidence_analysis` ON `evidence` (`analysis_id`);--> statement-breakpoint
CREATE TABLE `field_provenance` (
	`business_id` text NOT NULL,
	`field` text NOT NULL,
	`source` text NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	PRIMARY KEY(`business_id`, `field`),
	FOREIGN KEY (`business_id`) REFERENCES `businesses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `insights` (
	`id` text PRIMARY KEY NOT NULL,
	`analysis_id` text NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`summary` text NOT NULL,
	`actions` text NOT NULL,
	`impact` integer NOT NULL,
	`confidence` text NOT NULL,
	`business_ids` text NOT NULL,
	`evidence_ids` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`analysis_id`) REFERENCES `analyses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `insights_analysis` ON `insights` (`analysis_id`);--> statement-breakpoint
CREATE TABLE `jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`type` text NOT NULL,
	`payload` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`max_attempts` integer DEFAULT 3 NOT NULL,
	`run_after` integer NOT NULL,
	`locked_at` integer,
	`error` text,
	`result` text,
	`dedupe_key` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `jobs_status_run_after` ON `jobs` (`status`,`run_after`);--> statement-breakpoint
CREATE INDEX `jobs_dedupe` ON `jobs` (`dedupe_key`);--> statement-breakpoint
CREATE TABLE `profiles` (
	`business_id` text PRIMARY KEY NOT NULL,
	`summary` text NOT NULL,
	`offerings` text DEFAULT '[]' NOT NULL,
	`customer_segments` text DEFAULT '[]' NOT NULL,
	`price_tier` integer,
	`business_model` text,
	`channels` text DEFAULT '[]' NOT NULL,
	`attributes` text DEFAULT '[]' NOT NULL,
	`strengths` text DEFAULT '[]' NOT NULL,
	`complaints` text DEFAULT '[]' NOT NULL,
	`signals` text DEFAULT '{"hiring":false,"expanding":false,"recentNews":[]}' NOT NULL,
	`employee_min` integer,
	`employee_max` integer,
	`ownership` text,
	`year_founded` integer,
	`revenue` text NOT NULL,
	`revenue_band` text,
	`revenue_kind` text DEFAULT 'unknown' NOT NULL,
	`model` text NOT NULL,
	`content_hash` text NOT NULL,
	`owner_edited` integer DEFAULT false NOT NULL,
	`enriched_at` integer NOT NULL,
	FOREIGN KEY (`business_id`) REFERENCES `businesses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `tags` (
	`id` text PRIMARY KEY NOT NULL,
	`facet` text NOT NULL,
	`slug` text NOT NULL,
	`label` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tags_facet_slug` ON `tags` (`facet`,`slug`);