-- qb:generated
-- Hot-path composite and foreign-key indexes for monitoring, status pages,
-- incidents, maintenance suppression, notifications, and retention pruning.
CREATE INDEX IF NOT EXISTS "idx_incidents_monitor_status" ON "incidents" ("monitor_id", "status");
CREATE INDEX IF NOT EXISTS "idx_incidents_monitor_resolved_at" ON "incidents" ("monitor_id", "resolved_at");
CREATE INDEX IF NOT EXISTS "idx_incidents_monitor_started_at" ON "incidents" ("monitor_id", "started_at");
CREATE INDEX IF NOT EXISTS "idx_incident_updates_incident_id" ON "incident_updates" ("incident_id");
CREATE INDEX IF NOT EXISTS "idx_monitors_team_id" ON "monitors" ("team_id");
CREATE INDEX IF NOT EXISTS "idx_monitors_enabled_type" ON "monitors" ("enabled", "type");
CREATE INDEX IF NOT EXISTS "idx_team_members_team_user" ON "team_members" ("team_id", "user_id");
CREATE INDEX IF NOT EXISTS "idx_team_members_user_id" ON "team_members" ("user_id");
CREATE INDEX IF NOT EXISTS "idx_assertions_monitor_id" ON "assertions" ("monitor_id");
CREATE INDEX IF NOT EXISTS "idx_mwm_monitor_id" ON "maintenance_window_monitors" ("monitor_id");
CREATE INDEX IF NOT EXISTS "idx_mwm_window_id" ON "maintenance_window_monitors" ("maintenance_window_id");
CREATE INDEX IF NOT EXISTS "idx_mnc_monitor_id" ON "monitor_notification_channels" ("monitor_id");
CREATE INDEX IF NOT EXISTS "idx_status_pages_custom_domain" ON "status_pages" ("custom_domain");
CREATE INDEX IF NOT EXISTS "idx_status_pages_team_id" ON "status_pages" ("team_id");
CREATE INDEX IF NOT EXISTS "idx_spm_status_page_id" ON "status_page_monitors" ("status_page_id");
CREATE INDEX IF NOT EXISTS "idx_spm_monitor_id" ON "status_page_monitors" ("monitor_id");
CREATE INDEX IF NOT EXISTS "idx_sps_status_page_id" ON "status_page_subscribers" ("status_page_id");
CREATE INDEX IF NOT EXISTS "idx_crawled_pages_crawl_id" ON "crawled_pages" ("crawl_id");
CREATE INDEX IF NOT EXISTS "idx_crawled_pages_created_at" ON "crawled_pages" ("created_at");
CREATE INDEX IF NOT EXISTS "idx_dns_snapshots_monitor_type_id" ON "dns_snapshots" ("monitor_id", "record_type", "id");
CREATE INDEX IF NOT EXISTS "idx_ssl_certificates_monitor_id" ON "ssl_certificates" ("monitor_id");
CREATE INDEX IF NOT EXISTS "idx_domain_registrations_monitor_id" ON "domain_registrations" ("monitor_id");
CREATE INDEX IF NOT EXISTS "idx_lighthouse_reports_monitor_id" ON "lighthouse_reports" ("monitor_id");
CREATE INDEX IF NOT EXISTS "idx_port_scan_results_monitor_id" ON "port_scan_results" ("monitor_id");
CREATE INDEX IF NOT EXISTS "idx_ai_checks_monitor_id" ON "ai_checks" ("monitor_id");
CREATE INDEX IF NOT EXISTS "idx_crawls_monitor_id" ON "crawls" ("monitor_id");
CREATE INDEX IF NOT EXISTS "idx_heartbeat_monitors_monitor_id" ON "heartbeat_monitors" ("monitor_id");
CREATE INDEX IF NOT EXISTS "idx_webhook_subs_team_enabled" ON "webhook_subscriptions" ("team_id", "enabled");
CREATE INDEX IF NOT EXISTS "idx_status_reports_team_id" ON "status_reports" ("team_id");
CREATE INDEX IF NOT EXISTS "idx_status_report_updates_report_id" ON "status_report_updates" ("status_report_id");
CREATE INDEX IF NOT EXISTS "idx_status_report_monitors_report_id" ON "status_report_monitors" ("status_report_id");
CREATE INDEX IF NOT EXISTS "idx_notification_channels_team_id" ON "notification_channels" ("team_id");
