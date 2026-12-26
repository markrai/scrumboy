package main

import (
	"context"
	"crypto/tls"
	"errors"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	_ "time/tzdata" // embed IANA zone database for minimal runtimes (e.g. Alpine) without system tzdata

	"scrumboy/internal/abusepolicy"
	"scrumboy/internal/agora"
	assetapp "scrumboy/internal/application/asset"
	attachmentapp "scrumboy/internal/application/attachment"
	"scrumboy/internal/assets/blobstore"
	attachmentblob "scrumboy/internal/attachments/blobstore"
	"scrumboy/internal/backuparchive"
	"scrumboy/internal/config"
	"scrumboy/internal/db"
	"scrumboy/internal/httpapi"
	"scrumboy/internal/integration"
	"scrumboy/internal/integration/githubwebhook"
	"scrumboy/internal/mcp"
	"scrumboy/internal/migrate"
	"scrumboy/internal/oidc"
	"scrumboy/internal/projectcolor"
	"scrumboy/internal/publicorigin"
	"scrumboy/internal/store"
	"scrumboy/internal/tlsredirect"
)

// beforeServe dispatches recover-owner without reading SCRUMBOY_ABUSE_POLICY_FILE.
// HTTP startup still fail-closes on a missing or invalid configured policy file.
func beforeServe(args []string, policyFile string) (recoverOwner bool, policy abusepolicy.Policy, err error) {
	if len(args) > 1 && args[1] == "recover-owner" {
		return true, abusepolicy.Policy{}, nil
	}
	policy, err = abusepolicy.Load(policyFile)
	return false, policy, err
}

func main() {
	cfg := config.FromEnv()

	logger := log.New(os.Stdout, "", log.LstdFlags)
	for _, w := range cfg.Warnings {
		logger.Printf("warning: config: %s", w)
	}
	recoverOwner, abusePolicy, err := beforeServe(os.Args, cfg.AbusePolicyFile)
	if recoverOwner {
		if err := runRecoverOwner(cfg, os.Args[2:], os.Stdin, os.Stdout); err != nil {
			logger.Printf("recover-owner failed: %v", err)
			os.Exit(1)
		}
		return
	}
	if err != nil {
		logger.Fatalf("%v", err)
	}
	if !abusePolicy.RateLimits.Enabled {
		logger.Printf("warning: abuse policy: request rate limits disabled")
	}
	logger.Printf("abuse policy: %s", abusePolicy.LogSummary())

	sqlDB, err := db.Open(cfg.DBPath, db.Options{
		BusyTimeout: cfg.SQLiteBusyTimeout,
		JournalMode: cfg.SQLiteJournalMode,
		Synchronous: cfg.SQLiteSynchronous,
	})
	if err != nil {
		logger.Fatalf("open db: %v", err)
	}
	defer sqlDB.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := migrate.Apply(ctx, sqlDB); err != nil {
		logger.Fatalf("migrate: %v", err)
	}

	keyResolution, err := store.ResolveStartupEncryptionKey(ctx, sqlDB, cfg.TwoFactorEncryptionKey)
	if err != nil {
		switch {
		case errors.Is(err, store.ErrStartupEncryptionKeyRequired):
			logger.Fatalf("SCRUMBOY_ENCRYPTION_KEY is required because existing encrypted auth/security data is present. Restore the correct original SCRUMBOY_ENCRYPTION_KEY from backup or follow documented recovery guidance before changing DB state.")
		case errors.Is(err, store.ErrStartupEncryptionKeyInvalid):
			logger.Fatalf("invalid SCRUMBOY_ENCRYPTION_KEY for existing encrypted auth/security data. Restore the correct original SCRUMBOY_ENCRYPTION_KEY from backup or follow documented recovery guidance before changing DB state. Details: %v", err)
		default:
			logger.Fatalf("resolve SCRUMBOY_ENCRYPTION_KEY: %v", err)
		}
	}
	if keyResolution.InvalidIgnored {
		logger.Printf("warning: invalid SCRUMBOY_ENCRYPTION_KEY ignored because no encrypted auth/security data exists; continuing with 2FA setup and password reset disabled until a valid key is configured")
	}
	encKey := keyResolution.Key
	configuredOIDCIssuer := ""
	if cfg.OIDCEnabled() {
		configuredOIDCIssuer = cfg.OIDCIssuerCanonical
	}
	storeOpts := &store.StoreOptions{
		EncryptionKey:        encKey,
		ConfiguredOIDCIssuer: configuredOIDCIssuer,
		InstanceAuditEnabled: cfg.InstanceAuditEnabled,
		DrawingsDisabled:     !cfg.DrawingActive(),
		AssetBudgets: store.AssetBudgets{
			ProjectBytes:  cfg.AssetProjectBudgetBytes,
			InstanceBytes: cfg.AssetInstanceBudgetBytes,
		},
	}
	st := store.New(sqlDB, storeOpts)
	st.SetImportWorkLimits(abusePolicy.Safety.MaxProjectsPerImport, abusePolicy.Safety.MaxTodosPerImport)
	if malformed, err := st.CountMalformedPasswordHashes(ctx); err != nil {
		logger.Printf("warning: could not inspect local password hash health: %v", err)
	} else if malformed > 0 {
		logger.Printf("warning: %d user account(s) contain a malformed local password hash; those passwords are unusable until repaired through authenticated first-password setup or host-side recovery", malformed)
	}
	localAuthEnabled := !cfg.OIDCEnabled() || !cfg.OIDCLocalAuthDisabled
	if posture, err := st.OwnerRecoveryPosture(ctx, localAuthEnabled, cfg.OIDCEnabled()); err != nil {
		logger.Printf("warning: could not evaluate owner recovery posture: %v", err)
	} else if posture.OwnerCount > 0 {
		if posture.EffectiveOwnerCount == 0 {
			logger.Printf("WARNING: no owner has an effective login method under the current authentication configuration. Existing sessions may remain temporarily usable. Stop the service, back up the database, use 'scrumboy recover-owner --email <owner>' and enable the required authentication method.")
		} else if posture.EffectiveLocalOwners == 0 && posture.EffectiveSSOOwners > 0 {
			if posture.ProviderOnlyOwners == posture.OwnerCount {
				logger.Printf("warning: every owner relies exclusively on the configured external OIDC provider; establish at least one local owner recovery password to survive a provider outage")
			} else {
				logger.Printf("warning: no owner has effective local authentication; owner access currently depends on the configured external OIDC provider")
			}
		}
	}

	// One-time backfill: extract dominant colors for projects that have an image but still
	// carry the migration default '#888888'. Runs at startup and is a no-op once complete.
	if n, err := st.BackfillDominantColors(ctx, projectcolor.ExtractFromDataURL); err != nil {
		logger.Printf("backfill dominant colors: %v", err)
	} else if n > 0 {
		logger.Printf("backfilled dominant colors for %d projects", n)
	}

	var oidcSvc *oidc.Service
	if cfg.OIDCEnabled() {
		oidcSvc = oidc.New(oidc.Config{
			IssuerCanonical:     cfg.OIDCIssuerCanonical,
			ClientID:            cfg.OIDCClientID,
			ClientSecret:        cfg.OIDCClientSecret,
			RedirectURL:         cfg.OIDCRedirectURL,
			LocalAuthDisabled:   cfg.OIDCLocalAuthDisabled,
			AllowedEmailDomains: cfg.OIDCAllowedEmailDomains,
		})
		logger.Printf("OIDC enabled (issuer: %s)", cfg.OIDCIssuerCanonical)
		if len(cfg.OIDCAllowedEmailDomains) > 0 {
			logger.Printf("OIDC signup restricted to domains: %s", strings.Join(cfg.OIDCAllowedEmailDomains, ", "))
		}
	}
	logWebPushConfiguration(logger, cfg.ScrumboyMode, cfg.VAPIDPublicKey, cfg.VAPIDPrivateKey)
	logSMTPConfiguration(logger, cfg.SMTPHost, cfg.SMTPPort, cfg.SMTPFrom, cfg.SMTPPortExplicit, cfg.PublicBaseURL)

	maxB := cfg.MaxRequestBodyBytes
	if maxB <= 0 {
		maxB = 1 << 20
	}
	publicOrigin := publicorigin.New(cfg.PublicBaseURL, cfg.TrustProxy)

	// Inline-image asset files: one blob store, in-flight registry and janitor shared by the HTTP
	// server, MCP project deletion and the background loop.
	assetBlobs, err := blobstore.New(cfg.DataDir)
	if err != nil {
		logger.Fatalf("asset storage: %v", err)
	}
	assetPending := blobstore.NewPending()
	assetJanitor := assetapp.NewJanitor(assetapp.JanitorOptions{
		Store:       st,
		Blobs:       assetBlobs,
		Pending:     assetPending,
		Logger:      logger,
		FlagEnabled: cfg.InlineImagesActive(),
		Reaper:      st,
		DataDir:     cfg.DataDir,
	})
	// Project attachments have an isolated extensionless blob root and orphan sweep. Browser
	// transport is authenticated; MCP, CLI and native binary transfer stay absent.
	attachmentBlobs, err := attachmentblob.New(cfg.DataDir)
	if err != nil {
		logger.Fatalf("attachment storage: %v", err)
	}
	attachmentPending := attachmentblob.NewPending()
	attachmentJanitor := attachmentapp.NewJanitor(attachmentapp.JanitorOptions{
		Store: st, Blobs: attachmentBlobs, Pending: attachmentPending, Logger: logger,
	})
	archiveProjectCapacity := cfg.AssetProjectBudgetBytes
	if archiveProjectCapacity <= 0 {
		archiveProjectCapacity = backuparchive.HardProjectBlobBytes
	}
	if current, err := st.MaxProjectAssetUsage(ctx); err != nil {
		logger.Fatalf("backup capacity: %v", err)
	} else if current > archiveProjectCapacity {
		archiveProjectCapacity = current
	}
	if archiveProjectCapacity > backuparchive.HardProjectBlobBytes {
		logger.Printf("warning: a project exceeds the 10 GiB logical .sbz hard limit; preserve it with full-instance disaster recovery")
		archiveProjectCapacity = backuparchive.HardProjectBlobBytes
	}
	archiveLimits := backuparchive.LimitsForProjectBudget(archiveProjectCapacity)
	if cfg.InlineImagesActive() {
		logger.Printf("inline images: enabled (assets in %s)", assetBlobs.Root())
		if cfg.AssetProjectBudgetBytes == 0 || cfg.AssetInstanceBudgetBytes == 0 {
			logger.Printf("warning: uploaded-file storage budget disabled (SCRUMBOY_ASSET_*_BUDGET_MB=0)")
		}
	}
	if cfg.ScrumboyMode == "full" {
		if cfg.AttachmentsEnabled {
			policy := "restricted"
			if cfg.AttachmentAllowAllTypes {
				policy = "unrestricted"
			}
			logger.Printf("attachments: enabled (%s admission; blobs in %s)", policy, attachmentBlobs.Root())
		} else {
			logger.Printf("attachments: interactive capability disabled; retained data remains in backup and recovery paths")
		}
	}

	var srv *httpapi.Server
	github, githubErr := prepareGitHub(cfg, st, logger, func(provider integration.Provider, slug string, receiver *githubwebhook.Service) error {
		if srv == nil {
			return errors.New("server not ready")
		}
		return srv.ActivateGitHub(provider, slug, receiver)
	}, nil)
	if githubErr != nil {
		logger.Fatalf("GitHub App setup: %v", githubErr)
	}
	mcpH := mcp.New(st, mcp.Options{Mode: cfg.ScrumboyMode, PublicOrigin: publicOrigin, Logger: logger, AssetFiles: assetJanitor, AttachmentFiles: attachmentJanitor})
	useTLS := false
	if cfg.TLSCertFile != "" && cfg.TLSKeyFile != "" {
		if _, err := os.Stat(cfg.TLSCertFile); err == nil {
			if _, err := os.Stat(cfg.TLSKeyFile); err == nil {
				useTLS = true
			}
		}
	}

	srv = httpapi.NewServer(st, httpapi.Options{
		InstanceConfig:          cfg.InstanceInventory(),
		InstanceTLS:             useTLS,
		Logger:                  logger,
		MaxRequestBody:          cfg.MaxRequestBodyBytes,
		MaxTrelloImportBody:     cfg.MaxTrelloImportBytes,
		ScrumboyMode:            cfg.ScrumboyMode,
		PublicProjectsEnabled:   cfg.PublicProjectsEnabled,
		LandingPageEnabled:      cfg.LandingPageEnabled,
		DataDir:                 cfg.DataDir,
		MCPHandler:              mcpH,
		AgoraHandler:            agora.New(mcpH, agora.Options{MaxRequestBytes: maxB}),
		EncryptionKey:           encKey,
		OIDCService:             oidcSvc,
		GitHubProvider:          github.provider,
		GitHubAppSlug:           github.appSlug,
		GitHubWebhook:           github.webhook,
		GitHubManifest:          github.manifest,
		VAPIDPublicKey:          cfg.VAPIDPublicKey,
		VAPIDPrivateKey:         cfg.VAPIDPrivateKey,
		VAPIDSubscriber:         cfg.VAPIDSubscriber,
		PushDebug:               cfg.PushDebug,
		WallEnabled:             cfg.WallEnabled,
		DrawingEnabled:          cfg.DrawingActive(),
		WallDrawingEnabled:      cfg.WallDrawingActive(),
		MarkdownNotesEnabled:    cfg.MarkdownNotesEnabled,
		MermaidNotesEnabled:     cfg.MermaidNotesEnabled,
		InlineImagesEnabled:     cfg.InlineImagesEnabled,
		AssetBlobs:              assetBlobs,
		AssetPending:            assetPending,
		AssetJanitor:            assetJanitor,
		AttachmentFiles:         attachmentJanitor,
		AttachmentBlobs:         attachmentBlobs,
		AttachmentPending:       attachmentPending,
		AttachmentsEnabled:      cfg.AttachmentsEnabled,
		AttachmentMaxBytes:      cfg.AttachmentMaxBytes,
		AttachmentAllowAllTypes: cfg.AttachmentAllowAllTypes,
		ArchiveLimits:           &archiveLimits,
		SMTPHost:                cfg.SMTPHost,
		SMTPPort:                cfg.SMTPPort,
		SMTPUsername:            cfg.SMTPUsername,
		SMTPPassword:            cfg.SMTPPassword,
		SMTPFrom:                cfg.SMTPFrom,
		SMTPTLSMode:             cfg.SMTPTLSMode,
		SMTPDebug:               cfg.SMTPDebug,
		PublicBaseURL:           cfg.PublicBaseURL,
		PublicOrigin:            publicOrigin,
		TrustProxy:              cfg.TrustProxy,
		AbusePolicy:             &abusePolicy,
	})
	st.SetTodoAssignedPublisher(srv.PublishTodoAssigned)
	st.SetTodoLifecyclePublisher(srv.PublishTodoLifecycle)

	httpServer := &http.Server{
		Addr:              cfg.BindAddr,
		Handler:           srv,
		ReadHeaderTimeout: 5 * time.Second,
	}
	httpServer.RegisterOnShutdown(srv.ShutdownPublicStreams)

	_, port, _ := net.SplitHostPort(cfg.BindAddr)
	if port == "" {
		port = "8080"
	}

	go func() {
		protocol := "http"
		if useTLS {
			protocol = "https"
		}
		logger.Printf("listening on %s", cfg.BindAddr)
		logger.Printf("  Local:    %s://127.0.0.1:%s/", protocol, port)
		if cfg.IntranetIP != "" {
			logger.Printf("  Intranet: %s://%s:%s/", protocol, cfg.IntranetIP, port)
		}
		if useTLS {
			logger.Printf("HTTPS enabled (secure context).")
			logger.Printf("Plain http:// on this port is redirected to https:// (same host and path).")
		} else if cfg.IntranetIP != "" {
			logger.Printf("HTTP mode. To enable HTTPS for intranet: install mkcert, run mkcert -install, then mkcert %s localhost 127.0.0.1", cfg.IntranetIP)
		}
		var err error
		if useTLS {
			cert, tlsErr := tls.LoadX509KeyPair(cfg.TLSCertFile, cfg.TLSKeyFile)
			if tlsErr != nil {
				logger.Fatalf("load tls: %v", tlsErr)
			}
			tlsCfg := &tls.Config{
				Certificates: []tls.Certificate{cert},
				MinVersion:   tls.VersionTLS12,
			}
			baseLn, listenErr := net.Listen("tcp", cfg.BindAddr)
			if listenErr != nil {
				logger.Fatalf("listen: %v", listenErr)
			}
			ln := &tlsredirect.Listener{
				Inner:     baseLn,
				TLSConfig: tlsCfg,
				Log:       logger,
			}
			err = httpServer.Serve(ln)
		} else {
			err = httpServer.ListenAndServe()
		}
		if err != nil && err != http.ErrServerClosed {
			logger.Fatalf("listen: %v", err)
		}
	}()

	// Start background cleanup for expired temporary boards (any project with expires_at in the past).
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)

	go func() {
		ticker := time.NewTicker(1 * time.Hour) // Run every hour
		defer ticker.Stop()
		// Asset reconciliation starts shortly after startup (GC waits for it); the orphan-file
		// sweep runs 10 minutes after startup and then once a day.
		reconcileTimer := time.NewTimer(1 * time.Minute)
		defer reconcileTimer.Stop()
		sweepTimer := time.NewTimer(10 * time.Minute)
		defer sweepTimer.Stop()
		ticks := 0

		for {
			select {
			case <-reconcileTimer.C:
				assetJanitor.Tick(context.Background())
			case <-sweepTimer.C:
				assetJanitor.Sweep(context.Background())
				attachmentJanitor.Sweep(context.Background())
			case <-ticker.C:
				ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)

				deleted, expiredAssets, err := st.DeleteExpiredProjectsCollectingAssets(ctx)
				if err != nil {
					logger.Printf("cleanup expired projects: %v", err)
				} else {
					assetJanitor.RemoveFiles(expiredAssets)
					if deleted > 0 {
						logger.Printf("deleted %d expired projects", deleted)
					}
				}

				if deletedOAuth, err := st.DeleteExpiredOAuthArtifacts(ctx); err != nil {
					logger.Printf("cleanup expired oauth codes/tokens: %v", err)
				} else if deletedOAuth > 0 {
					logger.Printf("deleted %d expired/revoked oauth codes and tokens", deletedOAuth)
				}

				// WAL checkpoint to prevent unbounded WAL growth
				// TRUNCATE mode: checkpoint and truncate WAL file
				// This prevents the "week later it's slow" problem by keeping WAL small
				if _, err := sqlDB.ExecContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE)"); err != nil {
					logger.Printf("WAL checkpoint: %v", err)
				} else {
					logger.Printf("WAL checkpoint completed")
				}

				cancel()

				assetJanitor.Tick(context.Background())
				ticks++
				if ticks%24 == 0 {
					assetJanitor.Sweep(context.Background())
					attachmentJanitor.Sweep(context.Background())
				}
			case <-stop:
				return
			}
		}
	}()

	<-stop

	// Drain in-flight HTTP requests first so any final todo.assigned events
	// are published and enqueued before the webhook worker is stopped.
	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer shutdownCancel()
	if err := httpServer.Shutdown(shutdownCtx); err != nil {
		logger.Printf("shutdown: %v", err)
	}

	closeCtx, closeCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer closeCancel()
	srv.Close(closeCtx)
}

func logWebPushConfiguration(logger *log.Logger, mode, publicKey, privateKey string) {
	pub := strings.TrimSpace(publicKey)
	priv := strings.TrimSpace(privateKey)
	switch {
	case httpapi.PushConfigured(mode, publicKey, privateKey):
		logger.Printf("web push: enabled")
	case strings.TrimSpace(mode) == "anonymous" && pub != "" && priv != "":
		logger.Printf("web push: disabled (anonymous mode)")
	case pub != "" || priv != "":
		logger.Printf("web push: partial config ignored")
	default:
		logger.Printf("web push: disabled (set SCRUMBOY_VAPID_PUBLIC_KEY and SCRUMBOY_VAPID_PRIVATE_KEY)")
	}
}

func logSMTPConfiguration(logger *log.Logger, host string, port int, from string, portExplicit bool, publicBaseURL string) {
	switch {
	case httpapi.SMTPConfigured(host, port, from):
		logger.Printf("smtp: enabled (host=%s port=%d)", host, port)
		if strings.TrimSpace(publicBaseURL) == "" {
			logger.Printf("smtp: SCRUMBOY_PUBLIC_BASE_URL is missing or invalid; self-service password-reset emails are disabled until a valid public origin is configured (e.g. https://scrumboy.example.com)")
		}
	case httpapi.SMTPPartiallyConfigured(host, port, from, portExplicit):
		logger.Printf("smtp: partial or invalid config ignored (set SCRUMBOY_SMTP_HOST and SCRUMBOY_SMTP_FROM; SCRUMBOY_SMTP_PORT defaults to 587 and, when set, must be between 1 and 65535)")
	default:
		logger.Printf("smtp: disabled (set SCRUMBOY_SMTP_HOST and SCRUMBOY_SMTP_FROM to enable password-reset emails; SCRUMBOY_SMTP_PORT defaults to 587 when omitted)")
	}
}
