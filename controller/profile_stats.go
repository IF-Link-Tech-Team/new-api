package controller

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting/operation_setting"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/gin-gonic/gin"
)

// The IF.Link Accounts profile page summarises a member's Token usage through
// GET /api/profile-stats?subject=<Logto sub>. It is only for the Logto M2M
// application configured in PROFILE_STATS_ALLOWED_CLIENT_IDS, whose token must
// be issued for PROFILE_STATS_API_RESOURCE with scope profile:stats:read.
// Without PROFILE_STATS_API_RESOURCE, PROFILE_STATS_ALLOWED_CLIENT_IDS and
// LOGTO_ENDPOINT the endpoint answers 503 and reads nothing.

const profileStatsScope = "profile:stats:read"

type profileStatsConfig struct {
	issuer          string
	jwksURL         string
	apiResource     string
	allowedClients  map[string]bool
	oauthProviderID string
}

func (c profileStatsConfig) enabled() bool {
	return c.apiResource != "" && len(c.allowedClients) > 0 && c.issuer != ""
}

var (
	profileStatsVerifierLock sync.Mutex
	profileStatsVerifier     *oidc.IDTokenVerifier
	profileStatsVerifierKey  string
)

// loadProfileStatsConfig reads the optional settings. A partially configured
// endpoint is treated as misconfigured rather than enabled with defaults.
func loadProfileStatsConfig() (profileStatsConfig, error) {
	config := profileStatsConfig{
		allowedClients: map[string]bool{},
	}
	endpoint := strings.TrimSuffix(common.GetEnvOrDefaultString("LOGTO_ENDPOINT", ""), "/")
	config.apiResource = common.GetEnvOrDefaultString("PROFILE_STATS_API_RESOURCE", "")
	config.oauthProviderID = common.GetEnvOrDefaultString("PROFILE_STATS_OAUTH_PROVIDER_SLUG", "")
	clients := common.GetEnvOrDefaultString("PROFILE_STATS_ALLOWED_CLIENT_IDS", "")
	named := endpoint != "" || config.apiResource != "" || clients != ""
	if !named {
		return config, nil
	}
	if endpoint == "" || config.apiResource == "" || clients == "" {
		return config, errors.New("PROFILE_STATS_API_RESOURCE, PROFILE_STATS_ALLOWED_CLIENT_IDS and LOGTO_ENDPOINT are all required")
	}
	if !strings.HasPrefix(endpoint, "https://") {
		return config, errors.New("LOGTO_ENDPOINT must be https")
	}
	if !strings.HasPrefix(config.apiResource, "https://") {
		return config, errors.New("PROFILE_STATS_API_RESOURCE must be https")
	}
	for _, client := range strings.Split(clients, ",") {
		client = strings.TrimSpace(client)
		if client == "" {
			continue
		}
		config.allowedClients[client] = true
	}
	config.issuer = endpoint + "/oidc"
	config.jwksURL = config.issuer + "/jwks"
	return config, nil
}

// newProfileStatsVerifier verifies Logto access tokens against the tenant JWKS.
// The verifier is cached and rebuilt only when the issuer, JWKS URL or audience
// changes, so concurrent requests share one remote key set.
func newProfileStatsVerifier(config profileStatsConfig) *oidc.IDTokenVerifier {
	key := config.issuer + "\x00" + config.jwksURL + "\x00" + config.apiResource
	profileStatsVerifierLock.Lock()
	defer profileStatsVerifierLock.Unlock()
	if profileStatsVerifier != nil && profileStatsVerifierKey == key {
		return profileStatsVerifier
	}
	keySet := oidc.NewRemoteKeySet(context.Background(), config.jwksURL)
	profileStatsVerifier = oidc.NewVerifier(config.issuer, keySet, &oidc.Config{
		ClientID:             config.apiResource,
		SupportedSigningAlgs: []string{oidc.RS256, oidc.ES384},
	})
	profileStatsVerifierKey = key
	return profileStatsVerifier
}

type profileStatsClaims struct {
	ClientID string `json:"client_id"`
	Scope    string `json:"scope"`
}

// authorizeProfileStatsRequest returns the HTTP status to refuse the request,
// or 0 when the bearer token is valid for profile-stats.
func authorizeProfileStatsRequest(c *gin.Context, config profileStatsConfig) (int, string) {
	header := c.GetHeader("Authorization")
	token, found := strings.CutPrefix(header, "Bearer ")
	if !found || token == "" || strings.ContainsAny(token, " \t") {
		return http.StatusUnauthorized, "UNAUTHORIZED"
	}
	verified, err := newProfileStatsVerifier(config).Verify(c.Request.Context(), token)
	if err != nil {
		return http.StatusUnauthorized, "UNAUTHORIZED"
	}
	var claims profileStatsClaims
	if err := verified.Claims(&claims); err != nil {
		return http.StatusUnauthorized, "UNAUTHORIZED"
	}
	if !config.allowedClients[claims.ClientID] {
		return http.StatusForbidden, "FORBIDDEN"
	}
	scopes := strings.Fields(claims.Scope)
	if !slicesContains(scopes, profileStatsScope) {
		return http.StatusForbidden, "FORBIDDEN"
	}
	return 0, ""
}

func slicesContains(values []string, target string) bool {
	for _, value := range values {
		if value == target {
			return true
		}
	}
	return false
}

type profileStatsUsage struct {
	Days             int      `json:"days"`
	Calls            int64    `json:"calls"`
	PromptTokens     int64    `json:"prompt_tokens"`
	CompletionTokens int64    `json:"completion_tokens"`
	Quota            int64    `json:"quota"`
	Amount           *float64 `json:"amount"`
	Currency         *string  `json:"currency"`
}

type profileStatsDaily struct {
	Date  string `json:"date"`
	Count int64  `json:"count"`
}

type profileStatsPayload struct {
	SchemaVersion int                 `json:"schema_version"`
	Service       string              `json:"service"`
	Linked        bool                `json:"linked"`
	GeneratedAt   string              `json:"generated_at"`
	Totals        map[string]int64    `json:"totals"`
	Daily         []profileStatsDaily `json:"daily"`
	Items         []any               `json:"items"`
	Usage         *profileStatsUsage  `json:"usage"`
}

// profileAmount converts quota to the configured display currency, mirroring
// the console's FormatQuota. TOKENS keeps quota only.
func profileAmount(quota int64) (*float64, *string) {
	display := operation_setting.GetQuotaDisplayType()
	if display == operation_setting.QuotaDisplayTypeTokens {
		return nil, nil
	}
	usd := float64(quota) / common.QuotaPerUnit
	amount := usd * operation_setting.GetUsdToCurrencyRate(operation_setting.USDExchangeRate)
	var currency *string
	switch display {
	case operation_setting.QuotaDisplayTypeCNY:
		cny := "CNY"
		currency = &cny
	case operation_setting.QuotaDisplayTypeCustom:
		custom := operation_setting.GetCurrencySymbol()
		currency = &custom
	default:
		usdCurrency := "USD"
		currency = &usdCurrency
	}
	return &amount, currency
}

// GetProfileStats returns one member's Token usage for the IF.Link profile page
// (profile-stats v1). It reads existing consume logs and dashboard buckets only.
func GetProfileStats(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	config, err := loadProfileStatsConfig()
	if err != nil {
		common.SysError(common.LogText("profile-stats is misconfigured: %s", err.Error()))
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "PROFILE_STATS_NOT_CONFIGURED"})
		return
	}
	if !config.enabled() {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "PROFILE_STATS_NOT_CONFIGURED"})
		return
	}
	if status, code := authorizeProfileStatsRequest(c, config); status != 0 {
		c.JSON(status, gin.H{"error": code})
		return
	}
	subject := strings.TrimSpace(c.Query("subject"))
	if !validProfileSubject(subject) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "INVALID_SUBJECT"})
		return
	}

	now := time.Now()
	monthStart := now.Add(-30 * 24 * time.Hour).Unix()
	yearStart := now.Add(-371 * 24 * time.Hour).Unix()

	userId, linked, err := model.FindProfileUserId(subject, config.oauthProviderID)
	if err != nil {
		common.SysError(common.LogText("failed to resolve profile user: %s", err.Error()))
		c.JSON(http.StatusInternalServerError, gin.H{"error": "FETCH_FAILED"})
		return
	}
	payload := profileStatsPayload{
		SchemaVersion: 1,
		Service:       "token",
		Linked:        linked,
		GeneratedAt:   now.UTC().Format(time.RFC3339),
		Totals: map[string]int64{
			"calls_total":  0,
			"tokens_total": 0,
			"quota_total":  0,
		},
		Daily: []profileStatsDaily{},
		Items: []any{},
		Usage: nil,
	}
	if linked {
		allTime, err := model.SumProfileUsage(userId, 0)
		if err != nil {
			common.SysError(common.LogText("failed to sum profile usage: %s", err.Error()))
			c.JSON(http.StatusInternalServerError, gin.H{"error": "FETCH_FAILED"})
			return
		}
		recent, err := model.SumProfileUsage(userId, monthStart)
		if err != nil {
			common.SysError(common.LogText("failed to sum profile usage: %s", err.Error()))
			c.JSON(http.StatusInternalServerError, gin.H{"error": "FETCH_FAILED"})
			return
		}
		daily, err := model.ProfileDailyCallCounts(userId, yearStart)
		if err != nil {
			common.SysError(common.LogText("failed to read profile daily counts: %s", err.Error()))
			c.JSON(http.StatusInternalServerError, gin.H{"error": "FETCH_FAILED"})
			return
		}
		payload.Totals["calls_total"] = allTime.Calls
		payload.Totals["tokens_total"] = allTime.PromptTokens + allTime.CompletionTokens
		payload.Totals["quota_total"] = allTime.Quota
		amount, currency := profileAmount(recent.Quota)
		payload.Usage = &profileStatsUsage{
			Days:             30,
			Calls:            recent.Calls,
			PromptTokens:     recent.PromptTokens,
			CompletionTokens: recent.CompletionTokens,
			Quota:            recent.Quota,
			Amount:           amount,
			Currency:         currency,
		}
		for _, day := range daily {
			payload.Daily = append(payload.Daily, profileStatsDaily{Date: day.Date, Count: day.Count})
		}
	}
	c.JSON(http.StatusOK, payload)
}

func validProfileSubject(subject string) bool {
	if len(subject) < 1 || len(subject) > 128 {
		return false
	}
	for _, r := range subject {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '_' || r == '-') {
			return false
		}
	}
	return true
}
