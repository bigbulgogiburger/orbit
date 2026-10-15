# Shipped process and environment inventory

Lexical CANDIDATE inventory of generated shipped JavaScript, not AST-confirmed reads. Regex matches can occur in emitted source strings/template bodies and include writes. Tests named *.test.js and __tests__ are excluded; source maps are excluded. Comments beginning //, /*, * are skipped but full JavaScript tokenization was not performed. Original counts are preserved; see process-env-inventory-corrections.json for reviewed false positives and classifications. Functions passed process.env or using env/source aliases require separate data-flow analysis.

| Scope | JS files | Literal candidate names | Candidate occurrences | Dynamic key refs | Whole env refs |
|---|---:|---:|---:|---:|---:|---:|
| server_application | 795 | 175 | 275 | 5 | 109 |
| server_vendor | 303 | 22 | 38 | 3 | 51 |
| cli_bundle | 1 | 101 | 217 | 19 | 17 |

## server_application

| Name | First shipped reference | Occurrences |
|---|---|---:|
| AWS_ACCESS_KEY_ID | server/package/dist/secrets/aws-secrets-manager-provider.js:198 | 2 |
| AWS_CONFIG_FILE | server/package/dist/secrets/aws-secrets-manager-provider.js:208 | 1 |
| AWS_CONTAINER_CREDENTIALS_FULL_URI | server/package/dist/secrets/aws-secrets-manager-provider.js:205 | 1 |
| AWS_CONTAINER_CREDENTIALS_RELATIVE_URI | server/package/dist/secrets/aws-secrets-manager-provider.js:204 | 1 |
| AWS_DEFAULT_REGION | server/package/dist/secrets/aws-secrets-manager-provider.js:173 | 2 |
| AWS_PROFILE | server/package/dist/secrets/aws-secrets-manager-provider.js:196 | 1 |
| AWS_REGION | server/package/dist/secrets/aws-secrets-manager-provider.js:172 | 2 |
| AWS_ROLE_ARN | server/package/dist/secrets/aws-secrets-manager-provider.js:201 | 1 |
| AWS_SECRET_ACCESS_KEY | server/package/dist/secrets/aws-secrets-manager-provider.js:198 | 2 |
| AWS_SHARED_CREDENTIALS_FILE | server/package/dist/secrets/aws-secrets-manager-provider.js:208 | 1 |
| AWS_WEB_IDENTITY_TOKEN_FILE | server/package/dist/secrets/aws-secrets-manager-provider.js:201 | 1 |
| BETTER_AUTH_BASE_URL | server/package/dist/config.js:116 | 5 |
| BETTER_AUTH_SECRET | server/package/dist/agent-auth-jwt.js:18 | 3 |
| BETTER_AUTH_TRUSTED_ORIGINS | server/package/dist/index.js:526 | 1 |
| BETTER_AUTH_URL | server/package/dist/config.js:115 | 5 |
| CLAUDE_HOME | server/package/dist/routes/access.js:156 | 1 |
| CLAUDE_LOGIN_EDGE_TLS_TERMINATED | server/package/dist/app.js:513 | 1 |
| CLAUDE_LOGIN_TRUSTED_PROXIES | server/package/dist/app.js:502 | 1 |
| DATABASE_MIGRATION_URL | server/package/dist/config.js:216 | 1 |
| DATABASE_URL | server/package/dist/config.js:215 | 2 |
| HEARTBEAT_SCHEDULER_ENABLED | server/package/dist/config.js:242 | 1 |
| HEARTBEAT_SCHEDULER_INTERVAL_MS | server/package/dist/config.js:243 | 1 |
| HOME | server/package/dist/dev-watch-ignore.js:42 | 3 |
| HOST | server/package/dist/config.js:101 | 1 |
| HOSTNAME | server/package/dist/services/tool-runtime-supervisor.js:88 | 1 |
| LOGNAME | server/package/dist/log-redaction.js:34 | 1 |
| NODE_ENV | server/package/dist/middleware/logger.js:11 | 6 |
| NODE_PATH | server/package/dist/services/plugin-worker-manager.js:1933 | 1 |
| NOTIFY_SOCKET | server/package/dist/services/systemd-notify.js:3 | 1 |
| OPENAI_API_KEY | server/package/dist/adapters/codex-models.js:29 | 1 |
| OTEL_EXPORTER_OTLP_ENDPOINT | server/package/dist/instrumentation.js:39 | 1 |
| OTEL_EXPORTER_OTLP_PROTOCOL | server/package/dist/instrumentation.js:244 | 1 |
| OTEL_SERVICE_NAME | server/package/dist/instrumentation.js:384 | 1 |
| OTEL_SERVICE_VERSION | server/package/dist/instrumentation.js:378 | 1 |
| PAPERCLIP_ADAPTER_MODELS | server/package/dist/adapters/registry.js:854 | 1 |
| PAPERCLIP_AGENT_JWT_AUDIENCE | server/package/dist/agent-auth-jwt.js:31 | 1 |
| PAPERCLIP_AGENT_JWT_DISABLE_LEGACY_FALLBACK | server/package/dist/agent-auth-jwt.js:38 | 1 |
| PAPERCLIP_AGENT_JWT_ISSUER | server/package/dist/agent-auth-jwt.js:30 | 1 |
| PAPERCLIP_AGENT_JWT_SECRET | server/package/dist/agent-auth-jwt.js:18 | 4 |
| PAPERCLIP_AGENT_JWT_TTL_SECONDS | server/package/dist/agent-auth-jwt.js:29 | 1 |
| PAPERCLIP_ALLOWED_ATTACHMENT_TYPES | server/package/dist/attachment-types.js:143 | 1 |
| PAPERCLIP_ALLOWED_HOSTNAMES | server/package/dist/config.js:131 | 1 |
| PAPERCLIP_ANNOUNCEMENTS_ENABLED | server/package/dist/config.js:246 | 1 |
| PAPERCLIP_ANNOUNCEMENTS_FEED_URL | server/package/dist/config.js:247 | 1 |
| PAPERCLIP_API_URL | server/package/dist/index.js:727 | 10 |
| PAPERCLIP_ATTACHMENT_MAX_BYTES | server/package/dist/attachment-types.js:153 | 1 |
| PAPERCLIP_AUTH_BASE_URL_MODE | server/package/dist/config.js:107 | 1 |
| PAPERCLIP_AUTH_DISABLE_SIGN_UP | server/package/dist/config.js:127 | 1 |
| PAPERCLIP_AUTH_PUBLIC_BASE_URL | server/package/dist/config.js:114 | 5 |
| PAPERCLIP_AUTH_RATE_LIMIT_ENABLED | server/package/dist/auth/better-auth.js:202 | 1 |
| PAPERCLIP_BIND | server/package/dist/config.js:97 | 1 |
| PAPERCLIP_BIND_HOST | server/package/dist/config.js:106 | 1 |
| PAPERCLIP_BUILD_COMMIT | server/package/dist/build-commit.js:12 | 1 |
| PAPERCLIP_BUILD_VERSION | server/package/dist/build-version.js:20 | 1 |
| PAPERCLIP_CHAT_WEBHOOK_PUBLIC_URL | server/package/dist/config.js:212 | 1 |
| PAPERCLIP_CLOUD_API_ORIGIN | server/package/dist/routes/public-mcp.js:275 | 3 |
| PAPERCLIP_CLOUD_TENANT_SERVER_TOKEN | server/package/dist/middleware/auth.js:441 | 1 |
| PAPERCLIP_CONFIG | server/package/dist/paths.js:24 | 3 |
| PAPERCLIP_CONTEXT | server/package/dist/worktree-config.js:368 | 1 |
| PAPERCLIP_DB_BACKUP_ALERT_FILE | server/package/dist/index.js:598 | 1 |
| PAPERCLIP_DB_BACKUP_DIR | server/package/dist/config.js:167 | 1 |
| PAPERCLIP_DB_BACKUP_ENABLED | server/package/dist/config.js:158 | 3 |
| PAPERCLIP_DB_BACKUP_INTERVAL_MINUTES | server/package/dist/config.js:161 | 1 |
| PAPERCLIP_DB_BACKUP_MAX_AGE_HOURS | server/package/dist/index.js:596 | 1 |
| PAPERCLIP_DB_BACKUP_RETENTION_DAYS | server/package/dist/config.js:164 | 1 |
| PAPERCLIP_DEBUG_VERSION_RESOLUTION | server/package/dist/version.js:12 | 1 |
| PAPERCLIP_DECISIONS_OPEN_CAP | server/package/dist/services/decisions.js:198 | 1 |
| PAPERCLIP_DECISIONS_RECOVERY_GRACE_MS | server/package/dist/services/decisions.js:718 | 1 |
| PAPERCLIP_DECISIONS_SWEEP_BATCH_SIZE | server/package/dist/services/decisions.js:714 | 1 |
| PAPERCLIP_DECISION_SIGNING_SECRET | server/package/dist/services/decision-signing.js:116 | 1 |
| PAPERCLIP_DEPLOYMENT_EXPOSURE | server/package/dist/config.js:89 | 1 |
| PAPERCLIP_DEPLOYMENT_ID | server/package/dist/services/vercel-connect.js:172 | 1 |
| PAPERCLIP_DEPLOYMENT_MODE | server/package/dist/config-file.js:41 | 1 |
| PAPERCLIP_DEV_SERVER_STATUS_TOKEN | server/package/dist/routes/health.js:37 | 1 |
| PAPERCLIP_EMBEDDED_POSTGRES_VERBOSE | server/package/dist/index.js:292 | 1 |
| PAPERCLIP_ENABLE_COMPANY_DELETION | server/package/dist/config.js:154 | 1 |
| PAPERCLIP_FEEDBACK_EXPORT_BACKEND_TOKEN | server/package/dist/config.js:81 | 1 |
| PAPERCLIP_FEEDBACK_EXPORT_BACKEND_URL | server/package/dist/config.js:78 | 1 |
| PAPERCLIP_HOME | server/package/dist/worktree-config.js:365 | 2 |
| PAPERCLIP_IMPORT_ZIP_MAX_BYTES | server/package/dist/http/body-limits.js:20 | 1 |
| PAPERCLIP_INSTANCE_ID | server/package/dist/worktree-config.js:366 | 4 |
| PAPERCLIP_IN_WORKTREE | server/package/dist/routes/agents.js:3549 | 1 |
| PAPERCLIP_LISTEN_HOST | server/package/dist/index.js:735 | 1 |
| PAPERCLIP_LISTEN_PORT | server/package/dist/index.js:736 | 1 |
| PAPERCLIP_LOG_LEVEL | server/package/dist/middleware/logger.js:14 | 2 |
| PAPERCLIP_MANAGED_RUNTIME_EXPOSURE | server/package/dist/app.js:812 | 1 |
| PAPERCLIP_MANAGED_RUNTIME_HTTPS | server/package/dist/services/workspace-runtime.js:149 | 1 |
| PAPERCLIP_MANAGED_RUNTIME_PUBLIC_URL | server/package/dist/config.js:120 | 4 |
| PAPERCLIP_MCP_GATEWAY_AUTH_FAILURE_LIMIT | server/package/dist/services/tool-gateway.js:234 | 1 |
| PAPERCLIP_MCP_GATEWAY_AUTH_FAILURE_WINDOW_MS | server/package/dist/services/tool-gateway.js:233 | 1 |
| PAPERCLIP_MCP_GATEWAY_REQUEST_LIMIT | server/package/dist/services/tool-gateway.js:238 | 1 |
| PAPERCLIP_MCP_GATEWAY_REQUEST_WINDOW_MS | server/package/dist/services/tool-gateway.js:237 | 1 |
| PAPERCLIP_MCP_GATEWAY_SESSION_SETUP_LIMIT | server/package/dist/services/tool-gateway.js:246 | 1 |
| PAPERCLIP_MCP_GATEWAY_SESSION_SETUP_WINDOW_MS | server/package/dist/services/tool-gateway.js:245 | 1 |
| PAPERCLIP_MCP_GATEWAY_TOKEN_REQUEST_LIMIT | server/package/dist/services/tool-gateway.js:242 | 1 |
| PAPERCLIP_MCP_GATEWAY_TOKEN_REQUEST_WINDOW_MS | server/package/dist/services/tool-gateway.js:241 | 1 |
| PAPERCLIP_MIGRATION_AUTO_APPLY | server/package/dist/index.js:123 | 1 |
| PAPERCLIP_MIGRATION_PROMPT | server/package/dist/index.js:125 | 1 |
| PAPERCLIP_ONBOARDING_SEED_ADAPTER_TYPE | server/package/dist/services/onboarding-seed.js:31 | 1 |
| PAPERCLIP_OPENCODE_STORAGE_DIR | server/package/dist/services/feedback.js:408 | 1 |
| PAPERCLIP_OPEN_ON_LISTEN | server/package/dist/index.js:1562 | 1 |
| PAPERCLIP_PAGES_API_URL | server/package/dist/services/tool-access.js:2463 | 2 |
| PAPERCLIP_PUBLIC_URL | server/package/dist/config.js:112 | 7 |
| PAPERCLIP_RESPONSIBLE_USER_AUTHZ_MODE | server/package/dist/services/authorization.js:264 | 1 |
| PAPERCLIP_RESPONSIBLE_USER_AUTHZ_SHADOW | server/package/dist/services/authorization.js:265 | 1 |
| PAPERCLIP_RUNNER_API_COMPANY_CAPTURE_MAX_BYTES | server/package/dist/services/native-runtime/runner-api-response-limits.js:5 | 1 |
| PAPERCLIP_RUNNER_BINARY | server/package/dist/services/native-runtime/native-codex-runner.js:114 | 1 |
| PAPERCLIP_RUNNER_NETWORK_ACCESS | server/package/dist/services/heartbeat.js:16476 | 1 |
| PAPERCLIP_RUNNER_STATE_DIR | server/package/dist/services/native-runtime/native-harness-backup-stamp.js:6 | 2 |
| PAPERCLIP_RUNTIME_API_CANDIDATES_JSON | server/package/dist/index.js:738 | 1 |
| PAPERCLIP_RUNTIME_API_URL | server/package/dist/index.js:737 | 1 |
| PAPERCLIP_SECRETS_AWS_DELETE_RECOVERY_DAYS | server/package/dist/secrets/aws-secrets-manager-provider.js:151 | 2 |
| PAPERCLIP_SECRETS_AWS_DEPLOYMENT_ID | server/package/dist/secrets/aws-secrets-manager-provider.js:174 | 2 |
| PAPERCLIP_SECRETS_AWS_ENDPOINT | server/package/dist/secrets/aws-secrets-manager-provider.js:158 | 2 |
| PAPERCLIP_SECRETS_AWS_ENVIRONMENT | server/package/dist/secrets/aws-secrets-manager-provider.js:244 | 1 |
| PAPERCLIP_SECRETS_AWS_KMS_KEY_ID | server/package/dist/secrets/aws-secrets-manager-provider.js:175 | 2 |
| PAPERCLIP_SECRETS_AWS_PREFIX | server/package/dist/secrets/aws-secrets-manager-provider.js:242 | 1 |
| PAPERCLIP_SECRETS_AWS_PROVIDER_OWNER | server/package/dist/secrets/aws-secrets-manager-provider.js:247 | 1 |
| PAPERCLIP_SECRETS_AWS_REGION | server/package/dist/secrets/aws-secrets-manager-provider.js:171 | 2 |
| PAPERCLIP_SECRETS_MASTER_KEY | server/package/dist/secrets/local-encrypted-provider.js:33 | 2 |
| PAPERCLIP_SECRETS_MASTER_KEY_FILE | server/package/dist/config.js:230 | 4 |
| PAPERCLIP_SECRETS_PROVIDER | server/package/dist/config.js:57 | 4 |
| PAPERCLIP_SECRETS_STRICT_MODE | server/package/dist/config.js:85 | 11 |
| PAPERCLIP_STORAGE_LOCAL_DIR | server/package/dist/config.js:68 | 1 |
| PAPERCLIP_STORAGE_PROVIDER | server/package/dist/config.js:63 | 1 |
| PAPERCLIP_STORAGE_S3_BUCKET | server/package/dist/config.js:71 | 1 |
| PAPERCLIP_STORAGE_S3_ENDPOINT | server/package/dist/config.js:73 | 1 |
| PAPERCLIP_STORAGE_S3_FORCE_PATH_STYLE | server/package/dist/config.js:75 | 2 |
| PAPERCLIP_STORAGE_S3_PREFIX | server/package/dist/config.js:74 | 1 |
| PAPERCLIP_STORAGE_S3_REGION | server/package/dist/config.js:72 | 1 |
| PAPERCLIP_TAILNET_BIND_HOST | server/package/dist/config.js:30 | 1 |
| PAPERCLIP_TAILSCALE_BROKER_SOCKET | server/package/dist/services/workspace-runtime.js:106 | 1 |
| PAPERCLIP_TAILSCALE_DNS_NAME | server/package/dist/services/runtime-exposure/tailscale-hostname.js:22 | 1 |
| PAPERCLIP_TEAMS_CATALOG_DEFAULT_ADAPTER_TYPE | server/package/dist/services/onboarding-seed.js:32 | 2 |
| PAPERCLIP_TEAMS_CATALOG_DIR | server/package/dist/services/teams-catalog.js:18 | 1 |
| PAPERCLIP_TELEMETRY_BACKEND_TOKEN | server/package/dist/config.js:82 | 1 |
| PAPERCLIP_TELEMETRY_BACKEND_URL | server/package/dist/config.js:79 | 1 |
| PAPERCLIP_TEST_CONNECTION_DELIVERY_HOLD | server/package/dist/services/connection-intent-delivery.js:95 | 1 |
| PAPERCLIP_TOKEN_BROKER_ALLOWED_HOSTS | server/package/dist/services/tool-access.js:2459 | 1 |
| PAPERCLIP_TOOL_ACTION_SIGNING_SECRET | server/package/dist/worktree-config.js:427 | 2 |
| PAPERCLIP_TOOL_OAUTH_CLIENT_ID | server/package/dist/services/tool-access.js:6380 | 1 |
| PAPERCLIP_TOOL_OAUTH_CLIENT_SECRET | server/package/dist/services/tool-access.js:6383 | 1 |
| PAPERCLIP_TOOL_RUNTIME_TRUSTED_HOST | server/package/dist/app.js:603 | 5 |
| PAPERCLIP_TRUSTED_MCP_RUNTIME_HOST | server/package/dist/app.js:602 | 5 |
| PAPERCLIP_UI_DEV_MIDDLEWARE | server/package/dist/config.js:227 | 1 |
| PAPERCLIP_VITE_CACHE_DIR | server/package/dist/app.js:837 | 1 |
| PAPERCLIP_VITE_HMR_PROTOCOL | server/package/dist/app.js:831 | 1 |
| PAPERCLIP_WORKSPACE_REAPER_COOLDOWN_DAYS | server/package/dist/config.js:176 | 1 |
| PAPERCLIP_WORKTREES_DIR | server/package/dist/services/workspace-instance-cleanup.js:205 | 1 |
| PAPERCLIP_WORKTREE_NAME | server/package/dist/worktree-config.js:369 | 1 |
| PATH | server/package/dist/services/plugin-worker-manager.js:1932 | 2 |
| PORT | server/package/dist/config.js:208 | 4 |
| PROVIDER_TRACE_BASE_PATH | server/package/dist/services/provider-trace-store.js:19 | 1 |
| RUN_LOG_BASE_PATH | server/package/dist/services/run-log-store.js:419 | 1 |
| RUN_LOG_S3_BUCKET | server/package/dist/services/run-log-store.js:393 | 1 |
| RUN_LOG_S3_ENDPOINT | server/package/dist/services/run-log-store.js:399 | 1 |
| RUN_LOG_S3_FORCE_PATH_STYLE | server/package/dist/services/run-log-store.js:401 | 2 |
| RUN_LOG_S3_INFLIGHT_MIRROR_SECONDS | server/package/dist/services/run-log-store.js:408 | 1 |
| RUN_LOG_S3_PREFIX | server/package/dist/services/run-log-store.js:411 | 1 |
| RUN_LOG_S3_REGION | server/package/dist/services/run-log-store.js:398 | 1 |
| SANDBOX_ORPHAN_CLEANUP_SPOOL_DIR | server/package/dist/services/sandbox-orphan-cleanup-spool.js:15 | 1 |
| SENTRY_ENVIRONMENT | server/package/dist/routes/auth.js:48 | 1 |
| SENTRY_NAME | server/package/dist/sentry.js:246 | 1 |
| SENTRY_RELEASE | server/package/dist/sentry.js:242 | 1 |
| SERVE_UI | server/package/dist/config.js:224 | 2 |
| SHELL | server/package/dist/services/workspace-runtime.js:33 | 1 |
| STRANDED_RECENT_PROGRESS_EXEMPTION_MS | server/package/dist/services/recovery/service.js:74 | 1 |
| SystemRoot | server/package/dist/services/skill-source-git-snapshot.js:37 | 1 |
| TMPDIR | server/package/dist/services/skill-source-git-snapshot.js:37 | 1 |
| TRUST_PROXY | server/package/dist/app.js:360 | 1 |
| TZ | server/package/dist/services/plugin-worker-manager.js:1936 | 1 |
| USER | server/package/dist/log-redaction.js:33 | 1 |
| USERNAME | server/package/dist/log-redaction.js:35 | 1 |
| USERPROFILE | server/package/dist/log-redaction.js:48 | 2 |
| WORKSPACE_OPERATION_LOG_BASE_PATH | server/package/dist/services/workspace-operation-log-store.js:108 | 1 |

Dynamic keys:

- server/package/dist/services/plugin-install-guard.js:81: process.env[BUNDLED_CATALOG_ROOT_ENV_VAR]
- server/package/dist/services/tool-access.js:6379: process.env[clientIdEnv]
- server/package/dist/services/tool-access.js:6382: process.env[clientSecretEnv]
- server/package/dist/services/tool-gateway.js:3275: process.env[key]
- server/package/dist/adapters/http/remote-fetch.js:33: process.env[PRIVATE_ENDPOINT_ALLOWLIST_ENV]

Whole object / aliases:

- server/package/dist/app.js:390: passed_or_aliased_whole_object
- server/package/dist/app.js:452: passed_or_aliased_whole_object
- server/package/dist/app.js:456: passed_or_aliased_whole_object
- server/package/dist/dev-runner-worktree.js:86: passed_or_aliased_whole_object
- server/package/dist/dev-server-status.js:88: passed_or_aliased_whole_object
- server/package/dist/dev-server-status.js:94: passed_or_aliased_whole_object
- server/package/dist/dev-server-status.js:143: passed_or_aliased_whole_object
- server/package/dist/dev-server-status.js:149: passed_or_aliased_whole_object
- server/package/dist/dev-server-status.js:184: passed_or_aliased_whole_object
- server/package/dist/env-file-policy.js:2: passed_or_aliased_whole_object
- server/package/dist/sentry-dsn.js:14: passed_or_aliased_whole_object
- server/package/dist/startup-refusals.js:70: passed_or_aliased_whole_object
- server/package/dist/ui-branding.js:124: passed_or_aliased_whole_object
- server/package/dist/ui-branding.js:127: passed_or_aliased_whole_object
- server/package/dist/ui-branding.js:188: passed_or_aliased_whole_object
- server/package/dist/worktree-config.js:361: passed_or_aliased_whole_object
- server/package/dist/worktree-config.js:459: passed_or_aliased_whole_object
- server/package/dist/adapters/registry.js:860: passed_or_aliased_whole_object
- server/package/dist/auth/better-auth.js:149: passed_or_aliased_whole_object
- server/package/dist/auth/workspace-login-handoff.js:148: passed_or_aliased_whole_object
- server/package/dist/auth/workspace-login-handoff.js:163: passed_or_aliased_whole_object
- server/package/dist/auth/workspace-login-handoff.js:167: passed_or_aliased_whole_object
- server/package/dist/auth/workspace-login-handoff.js:171: passed_or_aliased_whole_object
- server/package/dist/auth/workspace-login-handoff.js:175: passed_or_aliased_whole_object
- server/package/dist/routes/agents.js:613: passed_or_aliased_whole_object
- server/package/dist/routes/agents.js:2026: passed_or_aliased_whole_object
- server/package/dist/routes/agents.js:3107: passed_or_aliased_whole_object
- server/package/dist/routes/board-chat.js:215: spread
- server/package/dist/routes/cloud.js:10: passed_or_aliased_whole_object
- server/package/dist/routes/environments.js:114: passed_or_aliased_whole_object
- server/package/dist/routes/execution-workspaces.js:592: spread
- server/package/dist/routes/health.js:73: passed_or_aliased_whole_object
- server/package/dist/routes/health.js:175: passed_or_aliased_whole_object
- server/package/dist/services/adapter-models-env.js:7: passed_or_aliased_whole_object
- server/package/dist/services/adapter-registry-bootstrap.js:24: passed_or_aliased_whole_object
- server/package/dist/services/agent-directory-working-copies.js:434: passed_or_aliased_whole_object
- server/package/dist/services/cloud-instance.js:14: passed_or_aliased_whole_object
- server/package/dist/services/cloud-instance.js:25: passed_or_aliased_whole_object
- server/package/dist/services/cloud-lifecycle-sync.js:25: passed_or_aliased_whole_object
- server/package/dist/services/cloud-lifecycle-sync.js:35: passed_or_aliased_whole_object
- server/package/dist/services/cloud-runtime-identity.js:120: passed_or_aliased_whole_object
- server/package/dist/services/cloud-runtime-identity.js:146: passed_or_aliased_whole_object
- server/package/dist/services/cloud-runtime-identity.js:147: passed_or_aliased_whole_object
- server/package/dist/services/cloud-runtime-identity.js:255: passed_or_aliased_whole_object
- server/package/dist/services/cloud-runtime-identity.js:294: passed_or_aliased_whole_object
- server/package/dist/services/cloud-runtime-identity.js:408: passed_or_aliased_whole_object
- server/package/dist/services/cloud-warm-standby.js:10: passed_or_aliased_whole_object
- server/package/dist/services/execution-policy-bootstrap.js:149: passed_or_aliased_whole_object
- server/package/dist/services/git-credentials.js:155: passed_or_aliased_whole_object
- server/package/dist/services/heartbeat.js:1112: passed_or_aliased_whole_object
- server/package/dist/services/heartbeat.js:1552: passed_or_aliased_whole_object
- server/package/dist/services/heartbeat.js:2517: passed_or_aliased_whole_object
- server/package/dist/services/heartbeat.js:2543: passed_or_aliased_whole_object
- server/package/dist/services/heartbeat.js:6185: passed_or_aliased_whole_object
- server/package/dist/services/heartbeat.js:6205: passed_or_aliased_whole_object
- server/package/dist/services/heartbeat.js:15252: passed_or_aliased_whole_object
- server/package/dist/services/heartbeat.js:18076: passed_or_aliased_whole_object
- server/package/dist/services/instance-settings.js:43: passed_or_aliased_whole_object
- server/package/dist/services/instance-settings.js:82: passed_or_aliased_whole_object
- server/package/dist/services/instance-settings.js:301: passed_or_aliased_whole_object
- server/package/dist/services/instance-settings.js:306: passed_or_aliased_whole_object
- server/package/dist/services/managed-config.js:276: passed_or_aliased_whole_object
- server/package/dist/services/managed-environments.js:96: passed_or_aliased_whole_object
- server/package/dist/services/managed-workspace-identity.js:46: passed_or_aliased_whole_object
- server/package/dist/services/managed-workspace-identity.js:212: passed_or_aliased_whole_object
- server/package/dist/services/paperclip-cloud-connector-enrollment.js:24: passed_or_aliased_whole_object
- server/package/dist/services/paperclip-cloud-connector-enrollment.js:85: passed_or_aliased_whole_object
- server/package/dist/services/paperclip-cloud-connector-enrollment.js:175: passed_or_aliased_whole_object
- server/package/dist/services/paperclip-cloud-connector-enrollment.js:179: passed_or_aliased_whole_object
- server/package/dist/services/paperclip-cloud-connector-enrollment.js:216: passed_or_aliased_whole_object
- server/package/dist/services/paperclip-cloud-connector-status.js:3: passed_or_aliased_whole_object
- server/package/dist/services/paperclip-cloud-connector.js:91: passed_or_aliased_whole_object
- server/package/dist/services/paperclip-cloud-connector.js:408: passed_or_aliased_whole_object
- server/package/dist/services/plugin-loader.js:123: passed_or_aliased_whole_object
- server/package/dist/services/plugin-loader.js:256: passed_or_aliased_whole_object
- server/package/dist/services/plugin-loader.js:312: passed_or_aliased_whole_object
- server/package/dist/services/routines.js:523: passed_or_aliased_whole_object
- server/package/dist/services/run-failure-report.js:57: passed_or_aliased_whole_object
- server/package/dist/services/setting-defaults.js:17: passed_or_aliased_whole_object
- server/package/dist/services/settings-visibility.js:18: passed_or_aliased_whole_object
- server/package/dist/services/smoke-lab.js:825: spread
- server/package/dist/services/tool-access.js:573: passed_or_aliased_whole_object
- server/package/dist/services/tool-content-guards.js:51: passed_or_aliased_whole_object
- server/package/dist/services/vercel-connect.js:32: passed_or_aliased_whole_object
- server/package/dist/services/vercel-connect.js:61: passed_or_aliased_whole_object
- server/package/dist/services/vercel-connect.js:123: passed_or_aliased_whole_object
- server/package/dist/services/workspace-git-operation-scheduler.js:55: passed_or_aliased_whole_object
- server/package/dist/services/workspace-git-operation-scheduler.js:69: passed_or_aliased_whole_object
- server/package/dist/services/workspace-readiness.js:33: passed_or_aliased_whole_object
- server/package/dist/services/workspace-readiness.js:118: passed_or_aliased_whole_object
- server/package/dist/services/workspace-readiness.js:147: passed_or_aliased_whole_object
- server/package/dist/services/workspace-runtime.js:541: passed_or_aliased_whole_object
- server/package/dist/services/workspace-runtime.js:627: spread
- server/package/dist/services/workspace-runtime.js:2120: spread
- server/package/dist/services/workspace-runtime.js:2327: passed_or_aliased_whole_object
- server/package/dist/services/workspace-runtime.js:3870: passed_or_aliased_whole_object
- server/package/dist/services/workspace-runtime.js:4813: passed_or_aliased_whole_object
- server/package/dist/adapters/process/execute.js:36: spread
- server/package/dist/adapters/process/test.js:52: spread
- server/package/dist/services/native-runtime/grok-runner-credentials.js:18: passed_or_aliased_whole_object
- server/package/dist/services/native-runtime/native-codex-runner.js:278: spread
- server/package/dist/services/native-runtime/native-session-executor.js:397: passed_or_aliased_whole_object
- server/package/dist/services/native-runtime/native-session-executor.js:411: passed_or_aliased_whole_object
- server/package/dist/services/native-runtime/native-session-executor.js:2605: passed_or_aliased_whole_object
- server/package/dist/services/native-runtime/native-session-executor.js:5522: passed_or_aliased_whole_object
- server/package/dist/services/native-runtime/native-session-executor.js:9507: passed_or_aliased_whole_object
- server/package/dist/services/native-runtime/provider-profile.js:209: passed_or_aliased_whole_object
- server/package/dist/services/native-runtime/runner-api-rollout.js:2: passed_or_aliased_whole_object
- server/package/dist/services/public-mcp/oauth.js:28: passed_or_aliased_whole_object

## server_vendor

| Name | First shipped reference | Occurrences |
|---|---|---:|
| $ | server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:56864 | 10 |
| ACPX_CLAUDE_ACP_SESSION_CREATE_TIMEOUT_MS | server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:50396 | 1 |
| ACPX_DEVIN_WINDSURF_VERSION | server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:51325 | 1 |
| ACPX_GEMINI_ACP_STARTUP_TIMEOUT_MS | server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:50388 | 1 |
| GEMINI_API_KEY | server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:50482 | 1 |
| GOOGLE_API_KEY | server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:50482 | 1 |
| PAPERCLIP_ACPX_BUILTIN_ROOT | server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:57379 | 2 |
| PAPERCLIP_ACPX_NATIVE_GUARDED | server/package/dist/vendor/paperclip-runner/drivers/acpx/native-distribution-integrity.js:191 | 1 |
| PAPERCLIP_ACPX_PROVIDER_PACKAGE_MANIFEST | server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:57353 | 3 |
| PAPERCLIP_ACPX_PROVIDER_PACKAGE_ROOT | server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:57349 | 3 |
| PAPERCLIP_NATIVE_RUNTIME_CONTEXT_PATH | server/package/dist/vendor/paperclip-runner/cli/opencode-app-server-proxy.js:32948 | 1 |
| PAPERCLIP_NORMALIZED_SESSION_ID | server/package/dist/vendor/paperclip-runner/cli/opencode-app-server-proxy.js:32992 | 2 |
| PAPERCLIP_OPENCODE_PERMISSION_MODE | server/package/dist/vendor/paperclip-runner/cli/opencode-app-server-proxy.js:32955 | 1 |
| PAPERCLIP_OPENCODE_RUNTIME_DIR | server/package/dist/vendor/paperclip-runner/cli/opencode-app-server-proxy.js:32932 | 1 |
| PAPERCLIP_RUNNER_INSTANCE_ID | server/package/dist/vendor/paperclip-runner/cli/opencode-app-server-proxy.js:32962 | 1 |
| PAPERCLIP_RUN_ID | server/package/dist/vendor/paperclip-runner/cli/opencode-app-server-proxy.js:32991 | 2 |
| PATH | server/package/dist/vendor/paperclip-runner/mock-core/local-runner.js:135 | 1 |
| SCENARIO_CHAT_ALLOW_INSECURE_HTTP | server/package/dist/vendor/paperclip-runner/live/scenario-chat-demo-server.js:567 | 1 |
| SCENARIO_CHAT_BASE_PATH | server/package/dist/vendor/paperclip-runner/live/scenario-chat-demo-server.js:565 | 1 |
| SCENARIO_CHAT_COMMIT_SHA | server/package/dist/vendor/paperclip-runner/live/scenario-chat-demo-server.js:566 | 1 |
| SCENARIO_CHAT_PUBLIC_ORIGIN | server/package/dist/vendor/paperclip-runner/live/scenario-chat-demo-server.js:558 | 1 |
| SCENARIO_CHAT_SOCKET_PATH | server/package/dist/vendor/paperclip-runner/live/scenario-chat-demo-server.js:557 | 1 |

Dynamic keys:

- server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:58017: process.env[providerRuntimeEnvironmentVariable]
- server/package/dist/vendor/paperclip-runner/mock-core/local-runner.js:17: process.env[key]
- server/package/dist/vendor/paperclip-runner/drivers/acpx/installation-integrity.js:1262: process.env[providerRuntimeEnvironmentVariable]

Whole object / aliases:

- server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:7209: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:49961: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:49966: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:49976: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:49993: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:50012: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:50069: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:50514: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:50533: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:50554: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:50591: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:50796: spread
- server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:50811: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:56717: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:56734: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:56921: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:57982: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:72323: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.js:74460: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/cli/eval-session.js:270: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/cli/opencode-app-server-proxy.js:29981: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/cli/opencode-app-server-proxy.js:31695: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/cli/opencode-app-server-proxy.js:31764: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/cli/opencode-app-server-proxy.js:32961: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/control-plane/durable-prp-control-plane.js:2525: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/drivers/native-mcp.js:1: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/eval/live-workflow-executor.js:394: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/live/runnerd-codex-transport.js:2231: spread
- server/package/dist/vendor/paperclip-runner/live/scenario-chat-demo-server.js:556: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/live/scenario-chat-loopback-proxy.js:5: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/live/tailnet-gateway.js:274: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/drivers/acpx/environment.js:72: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/drivers/acpx/installation-integrity.js:168: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/drivers/acpx/installation-integrity.js:346: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/drivers/acpx/installation-integrity.js:1216: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/drivers/acpx/native-distribution-integrity.js:192: spread
- server/package/dist/vendor/paperclip-runner/drivers/acpx/verified-runtime-executable.js:9: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/drivers/acpx/verified-runtime-executable.js:36: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/drivers/claude-managed/environment.js:7: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/drivers/claude-managed/environment.js:42: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/drivers/codex/app-server-transport.js:145: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/drivers/codex/app-server-transport.js:158: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/drivers/codex/codex-app-server-driver-impl.js:510: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/drivers/codex/codex-boundaries.js:21: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/drivers/codex/codex-security-config.js:89: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/drivers/codex/codex-security-config.js:128: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/drivers/codex/codex-security-config.js:152: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/drivers/codex/codex-security-config.js:168: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/drivers/codex/codex-security-config.js:260: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/drivers/opencode/opencode-server-driver.js:1508: passed_or_aliased_whole_object
- server/package/dist/vendor/paperclip-runner/drivers/opencode/opencode-server-driver.js:1574: passed_or_aliased_whole_object

## cli_bundle

| Name | First shipped reference | Occurrences |
|---|---|---:|
| AWS_ACCESS_KEY_ID | paperclipai/package/dist/index.js:45600 | 2 |
| AWS_CONFIG_FILE | paperclipai/package/dist/index.js:45643 | 1 |
| AWS_CONTAINER_CREDENTIALS_FULL_URI | paperclipai/package/dist/index.js:45640 | 1 |
| AWS_CONTAINER_CREDENTIALS_RELATIVE_URI | paperclipai/package/dist/index.js:45640 | 1 |
| AWS_DEFAULT_REGION | paperclipai/package/dist/index.js:45620 | 1 |
| AWS_PROFILE | paperclipai/package/dist/index.js:45633 | 1 |
| AWS_REGION | paperclipai/package/dist/index.js:45620 | 1 |
| AWS_ROLE_ARN | paperclipai/package/dist/index.js:45637 | 1 |
| AWS_SECRET_ACCESS_KEY | paperclipai/package/dist/index.js:45600 | 2 |
| AWS_SHARED_CREDENTIALS_FILE | paperclipai/package/dist/index.js:45643 | 1 |
| AWS_WEB_IDENTITY_TOKEN_FILE | paperclipai/package/dist/index.js:45637 | 1 |
| BETTER_AUTH_BASE_URL | paperclipai/package/dist/index.js:43012 | 5 |
| BETTER_AUTH_SECRET | paperclipai/package/dist/index.js:45154 | 1 |
| BETTER_AUTH_TRUSTED_ORIGINS | paperclipai/package/dist/index.js:53227 | 2 |
| BETTER_AUTH_URL | paperclipai/package/dist/index.js:43012 | 5 |
| CLAUDE_HOME | paperclipai/package/dist/index.js:59654 | 1 |
| CODEX_HOME | paperclipai/package/dist/index.js:59649 | 1 |
| DATABASE_URL | paperclipai/package/dist/index.js:43000 | 7 |
| DO_NOT_TRACK | paperclipai/package/dist/index.js:43136 | 1 |
| GH_TOKEN | paperclipai/package/dist/index.js:44173 | 1 |
| GITHUB_TOKEN | paperclipai/package/dist/index.js:44173 | 1 |
| HEARTBEAT_SCHEDULER_ENABLED | paperclipai/package/dist/index.js:53185 | 2 |
| HEARTBEAT_SCHEDULER_INTERVAL_MS | paperclipai/package/dist/index.js:53184 | 2 |
| HOME | paperclipai/package/dist/index.js:43658 | 4 |
| HOST | paperclipai/package/dist/index.js:51580 | 3 |
| KIMI_CODE_HOME | paperclipai/package/dist/index.js:59659 | 1 |
| NODE_PG_FORCE_NATIVE | paperclipai/package/dist/index.js:41100 | 1 |
| PAPERCLIP_AGENT_JWT_AUDIENCE | paperclipai/package/dist/index.js:53248 | 2 |
| PAPERCLIP_AGENT_JWT_ISSUER | paperclipai/package/dist/index.js:53241 | 2 |
| PAPERCLIP_AGENT_JWT_SECRET | paperclipai/package/dist/index.js:45154 | 4 |
| PAPERCLIP_AGENT_JWT_TTL_SECONDS | paperclipai/package/dist/index.js:53234 | 2 |
| PAPERCLIP_ALLOWED_HOSTNAMES | paperclipai/package/dist/index.js:51595 | 2 |
| PAPERCLIP_API_KEY | paperclipai/package/dist/index.js:52632 | 1 |
| PAPERCLIP_API_URL | paperclipai/package/dist/index.js:52587 | 1 |
| PAPERCLIP_AUTH_BASE_URL_MODE | paperclipai/package/dist/index.js:51591 | 1 |
| PAPERCLIP_AUTH_PUBLIC_BASE_URL | paperclipai/package/dist/index.js:43012 | 5 |
| PAPERCLIP_AUTH_STORE | paperclipai/package/dist/index.js:23072 | 2 |
| PAPERCLIP_BIND | paperclipai/package/dist/index.js:51578 | 3 |
| PAPERCLIP_BIND_HOST | paperclipai/package/dist/index.js:51579 | 2 |
| PAPERCLIP_COMPANY_ID | paperclipai/package/dist/index.js:49531 | 3 |
| PAPERCLIP_CONFIG | paperclipai/package/dist/index.js:23284 | 10 |
| PAPERCLIP_CONTEXT | paperclipai/package/dist/index.js:52190 | 5 |
| PAPERCLIP_DB_BACKUP_DIR | paperclipai/package/dist/index.js:51624 | 1 |
| PAPERCLIP_DB_BACKUP_ENABLED | paperclipai/package/dist/index.js:51605 | 1 |
| PAPERCLIP_DB_BACKUP_INTERVAL_MINUTES | paperclipai/package/dist/index.js:51608 | 1 |
| PAPERCLIP_DB_BACKUP_RETENTION_DAYS | paperclipai/package/dist/index.js:51612 | 1 |
| PAPERCLIP_DEPLOYMENT_EXPOSURE | paperclipai/package/dist/index.js:51574 | 3 |
| PAPERCLIP_DEPLOYMENT_MODE | paperclipai/package/dist/index.js:51572 | 2 |
| PAPERCLIP_DISABLE_CWD_ENV_FILE | paperclipai/package/dist/index.js:66941 | 1 |
| PAPERCLIP_EMBEDDED_POSTGRES_PORT | paperclipai/package/dist/index.js:41635 | 1 |
| PAPERCLIP_ENABLE_DARWIN_SSH_ENV_LAB | paperclipai/package/dist/index.js:55913 | 1 |
| PAPERCLIP_HOME | paperclipai/package/dist/index.js:22953 | 4 |
| PAPERCLIP_INSTANCE_ID | paperclipai/package/dist/index.js:22958 | 6 |
| PAPERCLIP_IN_WORKTREE | paperclipai/package/dist/index.js:45266 | 3 |
| PAPERCLIP_NO_BROWSER | paperclipai/package/dist/index.js:23195 | 3 |
| PAPERCLIP_OPEN_ON_LISTEN | paperclipai/package/dist/index.js:51527 | 6 |
| PAPERCLIP_PG_DUMP_PATH | paperclipai/package/dist/index.js:41994 | 1 |
| PAPERCLIP_PROJECT_WORKSPACE_ID | paperclipai/package/dist/index.js:49530 | 1 |
| PAPERCLIP_PSQL_PATH | paperclipai/package/dist/index.js:42022 | 1 |
| PAPERCLIP_PUBLIC_URL | paperclipai/package/dist/index.js:23188 | 6 |
| PAPERCLIP_RUNTIME_TOOLS_TOKEN | paperclipai/package/dist/index.js:66775 | 1 |
| PAPERCLIP_RUN_ID | paperclipai/package/dist/index.js:46183 | 2 |
| PAPERCLIP_SECRETS_AWS_DEPLOYMENT_ID | paperclipai/package/dist/index.js:45602 | 2 |
| PAPERCLIP_SECRETS_AWS_KMS_KEY_ID | paperclipai/package/dist/index.js:45626 | 1 |
| PAPERCLIP_SECRETS_AWS_REGION | paperclipai/package/dist/index.js:45620 | 1 |
| PAPERCLIP_SECRETS_MASTER_KEY | paperclipai/package/dist/index.js:23801 | 3 |
| PAPERCLIP_SECRETS_MASTER_KEY_FILE | paperclipai/package/dist/index.js:23805 | 6 |
| PAPERCLIP_SECRETS_PROVIDER | paperclipai/package/dist/index.js:51604 | 3 |
| PAPERCLIP_SECRETS_STRICT_MODE | paperclipai/package/dist/index.js:51661 | 3 |
| PAPERCLIP_SEED_EXPECTED_COMPANY_ID | paperclipai/package/dist/index.js:49531 | 2 |
| PAPERCLIP_SERVER_HOST | paperclipai/package/dist/index.js:52706 | 1 |
| PAPERCLIP_SERVER_PORT | paperclipai/package/dist/index.js:52707 | 1 |
| PAPERCLIP_SERVICE_MANAGED | paperclipai/package/dist/index.js:44656 | 2 |
| PAPERCLIP_SHIM_PATH | paperclipai/package/dist/index.js:44530 | 1 |
| PAPERCLIP_STORAGE_LOCAL_DIR | paperclipai/package/dist/index.js:51649 | 3 |
| PAPERCLIP_STORAGE_PROVIDER | paperclipai/package/dist/index.js:51603 | 3 |
| PAPERCLIP_STORAGE_S3_BUCKET | paperclipai/package/dist/index.js:51652 | 3 |
| PAPERCLIP_STORAGE_S3_ENDPOINT | paperclipai/package/dist/index.js:51654 | 3 |
| PAPERCLIP_STORAGE_S3_FORCE_PATH_STYLE | paperclipai/package/dist/index.js:51656 | 3 |
| PAPERCLIP_STORAGE_S3_PREFIX | paperclipai/package/dist/index.js:51655 | 3 |
| PAPERCLIP_STORAGE_S3_REGION | paperclipai/package/dist/index.js:51653 | 3 |
| PAPERCLIP_TAILNET_BIND_HOST | paperclipai/package/dist/index.js:24320 | 2 |
| PAPERCLIP_TASK_ID | paperclipai/package/dist/index.js:62806 | 2 |
| PAPERCLIP_TELEMETRY_DISABLED | paperclipai/package/dist/index.js:43133 | 1 |
| PAPERCLIP_TELEMETRY_ENDPOINT | paperclipai/package/dist/index.js:43145 | 1 |
| PAPERCLIP_TEST_POSTGRES_RESERVED_PORTS | paperclipai/package/dist/index.js:41636 | 1 |
| PAPERCLIP_TOOL_ACTION_SIGNING_SECRET | paperclipai/package/dist/index.js:49735 | 1 |
| PAPERCLIP_UI_DEV_MIDDLEWARE | paperclipai/package/dist/index.js:51434 | 2 |
| PAPERCLIP_UPDATE_CHECK | paperclipai/package/dist/index.js:46608 | 1 |
| PAPERCLIP_WORKSPACE_BASE_CWD | paperclipai/package/dist/index.js:49522 | 1 |
| PAPERCLIP_WORKTREES_DIR | paperclipai/package/dist/index.js:48089 | 1 |
| PAPERCLIP_WORKTREE_START_POINT | paperclipai/package/dist/index.js:48092 | 1 |
| PATH | paperclipai/package/dist/index.js:44290 | 3 |
| PGCONNECT_TIMEOUT | paperclipai/package/dist/index.js:37927 | 1 |
| PGSSLMODE | paperclipai/package/dist/index.js:37860 | 1 |
| PORT | paperclipai/package/dist/index.js:51637 | 4 |
| SERVE_UI | paperclipai/package/dist/index.js:51639 | 1 |
| SHELL | paperclipai/package/dist/index.js:44334 | 1 |
| USER | paperclipai/package/dist/index.js:37019 | 1 |
| USERNAME | paperclipai/package/dist/index.js:37019 | 1 |
| USERPROFILE | paperclipai/package/dist/index.js:63776 | 1 |

Dynamic keys:

- paperclipai/package/dist/index.js:23690: process.env[JWT_SECRET_ENV_KEY]
- paperclipai/package/dist/index.js:23716: process.env[TOOL_ACTION_SIGNING_SECRET_ENV_KEY]
- paperclipai/package/dist/index.js:36039: process.env[name]
- paperclipai/package/dist/index.js:36042: process.env[name]
- paperclipai/package/dist/index.js:37852: process.env["PG" + key.toUpperCase()]
- paperclipai/package/dist/index.js:37855: process.env[envVar]
- paperclipai/package/dist/index.js:43129: process.env[key]
- paperclipai/package/dist/index.js:43129: process.env[key]
- paperclipai/package/dist/index.js:51682: process.env[key]
- paperclipai/package/dist/index.js:51713: process.env[key]
- paperclipai/package/dist/index.js:52723: process.env[profile.apiKeyEnvVarName]
- paperclipai/package/dist/index.js:61420: process.env[opts.valueEnv]
- paperclipai/package/dist/index.js:64510: process.env[envName]
- paperclipai/package/dist/index.js:65032: process.env[opts.apiKeyEnv.trim()]
- paperclipai/package/dist/index.js:66774: process.env[endpointEnv]
- paperclipai/package/dist/index.js:66921: process.env[sourceEnvName]
- paperclipai/package/dist/index.js:66924: process.env[key]
- paperclipai/package/dist/index.js:66928: process.env[key]
- paperclipai/package/dist/index.js:66931: process.env[sourceEnvName]

Whole object / aliases:

- paperclipai/package/dist/index.js:35204: passed_or_aliased_whole_object
- paperclipai/package/dist/index.js:39524: passed_or_aliased_whole_object
- paperclipai/package/dist/index.js:39529: passed_or_aliased_whole_object
- paperclipai/package/dist/index.js:39591: passed_or_aliased_whole_object
- paperclipai/package/dist/index.js:41464: passed_or_aliased_whole_object
- paperclipai/package/dist/index.js:41500: passed_or_aliased_whole_object
- paperclipai/package/dist/index.js:42008: spread
- paperclipai/package/dist/index.js:42034: spread
- paperclipai/package/dist/index.js:44248: spread
- paperclipai/package/dist/index.js:44261: spread
- paperclipai/package/dist/index.js:46528: spread
- paperclipai/package/dist/index.js:49919: passed_or_aliased_whole_object
- paperclipai/package/dist/index.js:66227: passed_or_aliased_whole_object
- paperclipai/package/dist/index.js:66922: passed_or_aliased_whole_object
- paperclipai/package/dist/index.js:66949: passed_or_aliased_whole_object
- paperclipai/package/dist/index.js:66962: passed_or_aliased_whole_object
- paperclipai/package/dist/index.js:67110: spread

## 배포본에서 확인한 프로세스 실행

경로는 shipped/ 기준이다. 정적 관찰이며 대상 설치·실행과 <orbit> 수정은 하지 않았다.

| 구분 | 관찰 | 배포본 근거 |
|---|---|---|
| 외부 구현 경계 | claude_local/codex_local execute는 별도 npm adapter import이며 해당 package node_modules는 제공본에 없다. generic runChildProcess도 외부 adapter-utils 재수출/래핑이다. | server/package/dist/adapters/registry.js:5-8,127-156,200-229; adapters/utils.js:2-25,48-53; package.json:49-59,97-105 |
| generic process | config.command/args/cwd 사용. 문자열 config.env를 합치고 forbidden 키 제외, runtime Paperclip 키 우선, run ID/API_KEY authToken 삽입. 실제 stdio와 inherited sanitizer는 외부 구현이므로 모른다. | server/package/dist/adapters/process/execute.js:7-37,66-68 |
| 임시 instructions | 0600 임시 JSON을 만들고 env 경로 전달, finally 제거. | server/package/dist/adapters/process/execute.js:54-72 |
| CLI source map | 577 sources/577 contents, adapter-utils server-utils.ts는 sources[536]에 있으나 생성 CLI JS에 runChildProcess/sanitizeInheritedPaperclipEnv 이름은 없다. map의 사용되지 않은 소스는 실행 코드가 아니다. | paperclipai/package/dist/index.js.map; paperclipai/package/dist/index.js 전체 이름 검색 |
| board chat Claude | flag enableConferenceRoomChat와 company 접근 검사 후 spawn. argv -p - --output-format stream-json --include-partial-messages --verbose --append-system-prompt <systemPrompt> --model sonnet --dangerously-skip-permissions. cwd /tmp, stdio pipe/pipe/pipe. prompt를 stdin에 쓰고 닫으며 120초 SIGTERM 타이머. | server/package/dist/routes/board-chat.js:81-90,112,188-227,350-352 |
| board chat 상속 | env {...process.env,PAPERCLIP_API_URL,PAPERCLIP_COMPANY_ID}; 두 키만 덮어쓰고 다른 host secret 제거는 하지 않는다. | server/package/dist/routes/board-chat.js:214-218 |
| vendored Codex | 기본 codex app-server, cwd 지정, stdio pipe, Unix process group 옵션. default env sanitizer는 platform/auth-home/proxy/CA/temp 19개 allowlist와 GitHub projection. options.environment가 있으면 직접 사용. credential 포함 proxy는 제거. | server/package/dist/vendor/paperclip-runner/drivers/codex/app-server-transport.js:119-167,264-269 |
| GitHub projection | GH_TOKEN/GITHUB_TOKEN, enterprise token, askpass/socket/broker token, bounded GIT_CONFIG_KEY_/VALUE_를 복사. 비밀 전부 제거가 아니다. | server/package/dist/vendor/paperclip-runner/github-credential-environment.js:1-33,50-70 |
| active native input | host PATH/HOME/USER/LOGNAME/SHELL/TMP*/CODEX_HOME/XDG*/SystemRoot/PATHEXT 14개 allowlist+configured. heartbeat가 MCP 이름/URL/token을 추가해 runnerEnvironment 전달. | server/package/dist/services/native-runtime/native-session-executor.js:369-408; services/heartbeat.js:18075-18091 |
| active runner spawn | platform allowlist와 bootstrap ticket. provider credential은 explicitSource 있을 때만 별도 allowlist, GitHub projection. stdin/out/err는 diagnosticsDirectory 있으면 ignore, 없으면 pipe; Unix detached+unref. | server/package/dist/vendor/paperclip-runner/control-plane/durable-prp-control-plane.js:2468-2545,2650,2686-2692 |
| runner argv | connect/listen, state directory, run/session/turn/item/lease ID, runner version/digest, runtime/reconnect/lifecycle/idle 제한, 선택 ACP sidecar/OpenCode proxy 경로·digest. | server/package/dist/vendor/paperclip-runner/control-plane/durable-prp-control-plane.js:2547-2648 |
| 별도 helper | native-codex-runner spawn 함수는 전체 process.env를 상속하나 현재 서버 소비자는 그 모듈에서 binary resolver만 import. helper를 정상 실행 경로로 단정하지 않는다. | server/package/dist/services/native-runtime/native-codex-runner.js:263-282; native-session-executor.js:57; server dist import 검색 |
| native binary | bin/paperclip-runnerd 첫 16바이트 7f454c46020101000000000000000000, 크기36,987,800B의 ELF64 LE. 제공 bin 디렉터리에서 .exe는 없다. | server/package/dist/vendor/paperclip-runner/bin/paperclip-runnerd 헤더·디렉터리 정적 검사 |

## 비밀 흐름: 관찰

- local_encrypted는 PAPERCLIP_SECRETS_MASTER_KEY 또는 key 파일 사용, 없으면 randomBytes(32)+0600 생성. 저장은 AES-256-GCM, random12-byte IV, base64 tag/ciphertext. resolveVersion에서 복호화. 근거 secrets/local-encrypted-provider.js:6-61,168-195,241-244.
- provider registry는 real AWS 구현을 import하고 GCP/Vault는 stub import. GCP/Vault runtime resolveVersion은 unprocessable. stub 파일의 unused AWS export를 registry의 실제 AWS와 혼동하지 않는다. 근거 secrets/provider-registry.js:1-10; secrets/external-stub-providers.js:50-51,68-70.
- resolution은 같은 company, scope, 활성 secret/version, bindingContext 있는 경우 consumer/configPath 및 low-trust allowedBindingIds 검사 후 provider.resolveVersion 호출. strictMode는 sensitive key의 plain nonempty 저장을 막는다. 근거 services/secrets.js:687-713,845-885,1285-1314.
- resolveAdapterConfigForRuntime은 secret_ref/user_secret_ref를 plaintext env 값으로 바꾸고 config/secretKeys/manifest 반환. heartbeat는 env/agent/project/routine 비밀을 합친 runtimeConfig와 authToken을 adapter.execute에 전달. 근거 services/secrets.js:4148-4233,4291; services/heartbeat.js:1010-1080,17749-17761,18215-18223,18281.
- metadata secretKeys에 해당 env 값은 이벤트 저장 전 ***REDACTED***. run-secret-redaction은 암호화 registry material을 복호화해 문자열 치환하며 registry 필드 제거. 로그 마스킹과 자식 env 전달 차단은 별개이다. 근거 services/heartbeat.js:16978-16991; services/run-secret-redaction.js:27-55.

## 추론과 모름

**추론**: board chat가 활성이고 서버 env에 master key/JWT/DB/provider token 등이 존재하면 동일 값이 Claude 자식으로 넘어갈 수 있다. 정적 spread에서 도출한 가능성이다. 현재 환경 값, 실행된 자식, 외부 유출은 검사하지 않았으며 유출 발생을 주장하지 않는다.

**모름**: 제공되지 않은 local adapter와 adapter-utils npm 구현의 default flags/stdio/inherited secret 제거/timeout·kill. native ELF 내부 child env도 JS 관찰로 전부 확정하지 않는다. map의 unused sourceContent로 배포 실행을 증명하지 않는다.

## 환경 이름 해석

process-env-inventory.json은 생성 JS literal process.env 참조를 서버 앱175개, vendor22개, CLI101개로 분리한다. 범위 사이 중복, writes, bundled dependency 코드가 포함된다. env/source 별칭, 전체 객체 전달, OAuth 동적 이름, 사용자 configured env 때문에 모든 runtime 환경 이름의 완전한 목록은 아니다.

- adapters/http/remote-fetch.js:3,33: PRIVATE_ENDPOINT_ALLOWLIST_ENV = PAPERCLIP_HTTP_ADAPTER_PRIVATE_ENDPOINT_ALLOWLIST.
- services/plugin-install-guard.js:29,81: BUNDLED_CATALOG_ROOT_ENV_VAR는 다른 배포 모듈에서 import.
- services/tool-access.js:6374-6382: provider별 CLIENT_ID/CLIENT_SECRET 이름을 계산.
- services/tool-gateway.js:3275: key를 이용한 process.env[key] 조회.

## Orbit 판단

**가져갈 것**: run ID, 작업공간/실행 대상, 취소, 세션 handoff, 로그·메타·사용량의 adapter 규격; secret_ref 저장과 실행 직전 제한된 projection, 소비자별 binding·감사 manifest, env allowlist·log redaction의 분리.

**버릴 것**: board chat 전체 process.env 상속, skip-permissions 고정 argv, /tmp 고정 cwd를 Orbit 기본 위임에 복사하지 않는다. Orbit 승인 workspace/HOLD/런타임 의존성0 제약을 유지한다.

**추가 확인**: 외부 실제 npm adapter와 설치할 CLI 버전의 flags/stdio/session/secret boundary를 별도 검증해야 한다.

## Inventory correction

All original numbers above are lexical candidate counts, not AST-confirmed reads. Full corrections and exact references are in process-env-inventory-corrections.json. Vendor match $ occurs 10 times in generated source templates process.env.${CONSTANT}; it is a false environment name. PAPERCLIP_ACPX_NATIVE_GUARDED occurs once inside a child-bootstrap source string and is reclassified as generated child-source text. After removing $, vendor has 21 candidate names/28 occurrences; separating that child-source string leaves 20 names/27 containing-module expressions manually reviewed. Server175/CLI101 remain unparsed lexical candidate counts. Demo/mock vendor paths do not establish production reachability. Dynamic and whole-object counts have the same lexical-only limitation.
