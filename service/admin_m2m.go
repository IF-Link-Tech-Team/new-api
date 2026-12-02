package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/go-jose/go-jose/v4"
	"github.com/golang-jwt/jwt/v5"
)

const (
	// adminM2MClockLeeway is the clock skew allowed on exp and iat.
	adminM2MClockLeeway = 60 * time.Second
	// adminM2MKeyRefreshInterval is the minimum time between Logto JWKS fetches.
	adminM2MKeyRefreshInterval = time.Minute
)

var errAdminM2MKeysUnavailable = errors.New("Logto signing keys are unavailable")

var (
	// ErrAdminM2MTokenInvalid rejects a token that names the configured Logto
	// issuer but fails signature, audience, client or lifetime checks.
	ErrAdminM2MTokenInvalid = errors.New("admin m2m token is invalid")
	// ErrAdminM2MActorRequired rejects a valid token sent without the actor header.
	ErrAdminM2MActorRequired = errors.New("admin m2m actor subject is required")
	// ErrAdminM2MActorNotLinked rejects an actor subject no single user is linked to.
	ErrAdminM2MActorNotLinked = errors.New("admin m2m actor is not linked to a user")
)

// AdminM2MConfig lets a Logto machine-to-machine client call dashboard admin
// routes on behalf of a linked user.
type AdminM2MConfig struct {
	// Endpoint is the Logto base URL; the issuer is Endpoint + "/oidc".
	Endpoint string
	// Resource is the API resource indicator the token audience must equal.
	Resource string
	// ClientIDs are the Logto applications allowed to call.
	ClientIDs []string
}

// AdminM2MGrant is a verified admin M2M token. Its scopes use the dashboard
// access token scope names, so route declarations decide what it may call.
type AdminM2MGrant struct {
	ClientID string
	Scopes   []string
}

type adminM2MVerifier struct {
	issuer    string
	clientIDs []string
	verifier  *oidc.IDTokenVerifier
}

var adminM2M atomic.Pointer[adminM2MVerifier]

// InitAdminM2M configures admin M2M access from LOGTO_ENDPOINT,
// ADMIN_API_RESOURCE and ADMIN_M2M_ALLOWED_CLIENT_IDS. It stays disabled,
// leaving dashboard authentication unchanged, unless all three are set.
func InitAdminM2M() error {
	config := AdminM2MConfig{
		Endpoint: strings.TrimSpace(os.Getenv("LOGTO_ENDPOINT")),
		Resource: strings.TrimSpace(os.Getenv("ADMIN_API_RESOURCE")),
	}
	for clientID := range strings.SplitSeq(os.Getenv("ADMIN_M2M_ALLOWED_CLIENT_IDS"), ",") {
		if clientID = strings.TrimSpace(clientID); clientID != "" {
			config.ClientIDs = append(config.ClientIDs, clientID)
		}
	}
	if config.Endpoint == "" || config.Resource == "" || len(config.ClientIDs) == 0 {
		if config.Resource != "" || len(config.ClientIDs) > 0 {
			common.SysLog(common.LogText("WARNING: Logto admin M2M access is disabled: LOGTO_ENDPOINT, ADMIN_API_RESOURCE and ADMIN_M2M_ALLOWED_CLIENT_IDS must all be set"))
		}
		return ConfigureAdminM2M(AdminM2MConfig{}, nil)
	}
	if err := ConfigureAdminM2M(config, &http.Client{Timeout: 10 * time.Second}); err != nil {
		return err
	}
	common.SysLog(common.LogText("Logto admin M2M access enabled for resource %s (%d allowed clients)", config.Resource, len(config.ClientIDs)))
	return nil
}

// ConfigureAdminM2M replaces the admin M2M verifier. A config without an
// endpoint disables admin M2M access. Signing keys are fetched from the Logto
// JWKS through client and cached.
func ConfigureAdminM2M(config AdminM2MConfig, client *http.Client) error {
	if config.Endpoint == "" {
		adminM2M.Store(nil)
		return nil
	}
	endpoint, err := url.Parse(strings.TrimRight(config.Endpoint, "/"))
	if err != nil || endpoint.Host == "" || endpoint.User != nil || endpoint.RawQuery != "" || endpoint.Fragment != "" {
		return errors.New("LOGTO_ENDPOINT must be an absolute URL without user info, query or fragment")
	}
	loopback := endpoint.Hostname() == "localhost"
	if ip := net.ParseIP(endpoint.Hostname()); ip != nil && ip.IsLoopback() {
		loopback = true
	}
	if endpoint.Scheme != "https" && (endpoint.Scheme != "http" || !loopback) {
		return errors.New("LOGTO_ENDPOINT must use https; http is accepted only for loopback hosts")
	}
	if config.Resource == "" || len(config.ClientIDs) == 0 {
		return errors.New("admin M2M access requires ADMIN_API_RESOURCE and ADMIN_M2M_ALLOWED_CLIENT_IDS")
	}
	if client == nil {
		client = http.DefaultClient
	}
	issuer := endpoint.String() + "/oidc"
	keys := newAdminM2MKeySet(client, issuer+"/jwks")
	adminM2M.Store(&adminM2MVerifier{
		issuer:    issuer,
		clientIDs: slices.Clone(config.ClientIDs),
		verifier: oidc.NewVerifier(issuer, keys, &oidc.Config{
			// go-oidc checks that the audience contains ClientID.
			ClientID:             config.Resource,
			SupportedSigningAlgs: []string{oidc.RS256, oidc.ES384},
			// go-oidc rejects exp before Now() with no skew; moving its clock
			// back applies the leeway.
			Now: func() time.Time { return time.Now().Add(-adminM2MClockLeeway) },
		}),
	})
	return nil
}

// adminM2MCandidate returns the verifier when raw is a JWT whose unverified
// issuer is the configured Logto issuer, and nil otherwise or while admin M2M
// access is disabled.
func adminM2MCandidate(raw string) *adminM2MVerifier {
	config := adminM2M.Load()
	if config == nil {
		return nil
	}
	unverified := jwt.RegisteredClaims{}
	if _, _, err := jwt.NewParser().ParseUnverified(raw, &unverified); err != nil || unverified.Issuer != config.issuer {
		return nil
	}
	return config
}

// IsAdminM2MToken reports, without verifying it, whether raw claims to be a
// Logto admin M2M token. Such a token is never a PAT or a relay API key.
func IsAdminM2MToken(raw string) bool {
	return adminM2MCandidate(raw) != nil
}

// ParseAdminM2MToken verifies a Logto admin M2M access token. Every token
// IsAdminM2MToken accepts is a candidate, even when verification fails, so it
// never falls through to PAT or relay API key authentication. Verifying a
// token signed with an unknown key fetches the Logto JWKS again.
func ParseAdminM2MToken(ctx context.Context, raw string) (grant AdminM2MGrant, candidate bool, err error) {
	config := adminM2MCandidate(raw)
	if config == nil {
		return AdminM2MGrant{}, false, nil
	}
	token, err := config.verifier.Verify(ctx, raw)
	if err != nil {
		return AdminM2MGrant{}, true, fmt.Errorf("%w: %v", ErrAdminM2MTokenInvalid, err)
	}
	if token.IssuedAt.IsZero() || token.IssuedAt.After(time.Now().Add(adminM2MClockLeeway)) {
		return AdminM2MGrant{}, true, fmt.Errorf("%w: iat is missing or in the future", ErrAdminM2MTokenInvalid)
	}
	var rawClaims json.RawMessage
	if err := token.Claims(&rawClaims); err != nil {
		return AdminM2MGrant{}, true, fmt.Errorf("%w: %v", ErrAdminM2MTokenInvalid, err)
	}
	var claims struct {
		ClientID string `json:"client_id"`
		Scope    string `json:"scope"`
	}
	if err := common.Unmarshal(rawClaims, &claims); err != nil {
		return AdminM2MGrant{}, true, fmt.Errorf("%w: %v", ErrAdminM2MTokenInvalid, err)
	}
	if claims.ClientID == "" || !slices.Contains(config.clientIDs, claims.ClientID) {
		return AdminM2MGrant{}, true, fmt.Errorf("%w: client %q is not allowed", ErrAdminM2MTokenInvalid, claims.ClientID)
	}
	return AdminM2MGrant{ClientID: claims.ClientID, Scopes: strings.Fields(claims.Scope)}, true, nil
}

// adminM2MKeySet is the Logto oidc.KeySet. It keeps the fetched JWKS for at
// least minInterval, so tokens with an unknown key id reuse the cached keys
// instead of making every request fetch the JWKS. Concurrent fetches serialize
// on the lock, so at most one fetch starts per window.
type adminM2MKeySet struct {
	client      *http.Client
	url         string
	minInterval time.Duration
	now         func() time.Time

	mu        sync.Mutex
	fetchedAt time.Time
	keys      []jose.JSONWebKey
}

func newAdminM2MKeySet(client *http.Client, url string) *adminM2MKeySet {
	return &adminM2MKeySet{client: client, url: url, minInterval: adminM2MKeyRefreshInterval, now: time.Now}
}

func (s *adminM2MKeySet) VerifySignature(ctx context.Context, raw string) ([]byte, error) {
	jws, err := jose.ParseSigned(raw, []jose.SignatureAlgorithm{jose.RS256, jose.ES384})
	if err != nil {
		return nil, err
	}
	if len(jws.Signatures) != 1 {
		return nil, errors.New("admin M2M token must carry exactly one signature")
	}
	keyID := jws.Signatures[0].Header.KeyID
	if payload, ok := adminM2MVerifyWithKeys(jws, keyID, s.cachedKeys()); ok {
		return payload, nil
	}
	keys, err := s.refresh(ctx)
	if err != nil {
		return nil, err
	}
	if payload, ok := adminM2MVerifyWithKeys(jws, keyID, keys); ok {
		return payload, nil
	}
	return nil, errors.New("no Logto signing key matches the token")
}

func adminM2MVerifyWithKeys(jws *jose.JSONWebSignature, keyID string, keys []jose.JSONWebKey) ([]byte, bool) {
	for i := range keys {
		if keyID != "" && keys[i].KeyID != keyID {
			continue
		}
		if payload, err := jws.Verify(&keys[i]); err == nil {
			return payload, true
		}
	}
	return nil, false
}

func (s *adminM2MKeySet) cachedKeys() []jose.JSONWebKey {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.keys
}

// refresh fetches the JWKS unless one was fetched within minInterval. The
// fetch does not depend on the caller's request context, so a canceled
// request cannot abort it for requests waiting on the lock.
func (s *adminM2MKeySet) refresh(ctx context.Context) ([]jose.JSONWebKey, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.fetchedAt.IsZero() && s.now().Sub(s.fetchedAt) < s.minInterval {
		return nil, errAdminM2MKeysUnavailable
	}
	s.fetchedAt = s.now()
	fetchCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	keys, err := s.fetch(fetchCtx)
	if err != nil {
		return nil, err
	}
	s.keys = keys
	return keys, nil
}

func (s *adminM2MKeySet) fetch(ctx context.Context) ([]jose.JSONWebKey, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, s.url, nil)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", errAdminM2MKeysUnavailable, err)
	}
	request.Header.Set("Accept", "application/json")
	response, err := s.client.Do(request)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", errAdminM2MKeysUnavailable, err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%w: JWKS status %d", errAdminM2MKeysUnavailable, response.StatusCode)
	}
	var set jose.JSONWebKeySet
	if err := common.DecodeJson(io.LimitReader(response.Body, 1<<20), &set); err != nil {
		return nil, fmt.Errorf("%w: %v", errAdminM2MKeysUnavailable, err)
	}
	if len(set.Keys) == 0 {
		return nil, fmt.Errorf("%w: the JWKS is empty", errAdminM2MKeysUnavailable)
	}
	return set.Keys, nil
}
