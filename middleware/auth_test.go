package middleware

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/service/authz"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/golang-jwt/jwt/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func setupDashboardAuthMiddlewareTest(t *testing.T) {
	t.Helper()
	previousDB := model.DB
	previousLogDB := model.LOG_DB
	previousType := common.MainDatabaseType()
	previousRedis := common.RedisEnabled
	previousSecret := common.SessionSecret
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(&model.User{}, &model.UserSession{}, &model.AuditLog{}, &model.UserAccessToken{}, &model.Option{}))
	model.DB = db
	model.LOG_DB = db
	common.SetMainDatabaseType(common.DatabaseTypeSQLite)
	common.RedisEnabled = false
	common.SessionSecret = "middleware-auth-test-secret"
	require.NoError(t, model.EnsureLegacyAccessTokenRetireAt(time.Now().Unix()))
	t.Cleanup(func() {
		model.DB = previousDB
		model.LOG_DB = previousLogDB
		common.SetMainDatabaseType(previousType)
		common.RedisEnabled = previousRedis
		common.SessionSecret = previousSecret
	})
}

func issueExpiredDashboardAccessToken(t *testing.T, identity service.AuthIdentity) string {
	t.Helper()
	claims := jwt.MapClaims{
		"iss":       "new-api",
		"aud":       []string{"new-api-dashboard"},
		"sub":       fmt.Sprintf("%d", identity.UserID),
		"token_use": "access",
		"sid":       identity.SessionID,
		"uv":        identity.UserAuthVersion,
		"sv":        identity.SessionVersion,
		"exp":       time.Now().Add(-time.Minute).Unix(),
		"nbf":       time.Now().Add(-2 * time.Minute).Unix(),
		"iat":       time.Now().Add(-2 * time.Minute).Unix(),
	}
	mac := hmac.New(sha256.New, []byte(common.SessionSecret))
	_, err := mac.Write([]byte("new-api/auth/access/v1"))
	require.NoError(t, err)
	token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(mac.Sum(nil))
	require.NoError(t, err)
	return token
}

func tamperDashboardToken(token string) string {
	tamperAt := len(token) - 2
	replacement := "x"
	if token[tamperAt] == 'x' {
		replacement = "y"
	}
	return token[:tamperAt] + replacement + token[tamperAt+1:]
}

func createMiddlewarePATUser(t *testing.T, username, token string) *model.User {
	t.Helper()
	user := &model.User{
		Username: username, Password: "password-placeholder", Role: common.RoleCommonUser,
		Status: common.UserStatusEnabled, Group: "default", AccessToken: &token, AuthVersion: 1,
		AffCode: "middleware-aff-" + username,
	}
	require.NoError(t, model.DB.Create(user).Error)
	return user
}

// Read-only API key routes (/api/usage/token, /api/log/token) are called by
// scripts, not the web console, so their errors are translated by the backend
// in the language the request asks for.
func TestTokenAuthReadOnlyTranslatesErrors(t *testing.T) {
	require.NoError(t, i18n.Init())
	for _, tc := range []struct {
		acceptLanguage string
		want           string
	}{
		{"zh-CN", "未提供令牌"},
		{"en-US", "Token not provided"},
	} {
		recorder := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(recorder)
		c.Request = httptest.NewRequest(http.MethodGet, "/api/log/token", nil)
		c.Request.Header.Set("Accept-Language", tc.acceptLanguage)
		TokenAuthReadOnly()(c)
		assert.True(t, c.IsAborted(), tc.acceptLanguage)
		assert.Equal(t, http.StatusUnauthorized, recorder.Code, tc.acceptLanguage)
		assert.JSONEq(t, `{"success":false,"message":"`+tc.want+`"}`, recorder.Body.String(), tc.acceptLanguage)
	}
}

func TestUserAuthAllowsOpaqueDottedPAT(t *testing.T) {
	setupDashboardAuthMiddlewareTest(t)
	user := createMiddlewarePATUser(t, "dotted-pat-user", "opaque.key.with-dots")
	router := gin.New()
	router.GET("/protected", UserAuth(), func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"id": c.GetInt("id")})
	})
	request := httptest.NewRequest(http.MethodGet, "/protected", nil)
	request.Header.Set("Authorization", "Bearer opaque.key.with-dots")
	response := httptest.NewRecorder()

	router.ServeHTTP(response, request)

	assert.Equal(t, http.StatusOK, response.Code)
	var body struct {
		ID int `json:"id"`
	}
	require.NoError(t, common.Unmarshal(response.Body.Bytes(), &body))
	assert.Equal(t, user.Id, body.ID)
}

func TestUserAuthNeverFallsBackForRecognizedInvalidInternalJWT(t *testing.T) {
	setupDashboardAuthMiddlewareTest(t)
	identity := service.AuthIdentity{UserID: 42, SessionID: "session-42", UserAuthVersion: 1, SessionVersion: 1}
	token, _, err := service.IssueAccessToken(identity)
	require.NoError(t, err)
	tampered := tamperDashboardToken(token)
	createMiddlewarePATUser(t, "jwt-fallback-user", tampered)
	router := gin.New()
	router.GET("/protected", UserAuth(), func(c *gin.Context) {
		c.Status(http.StatusNoContent)
	})
	request := httptest.NewRequest(http.MethodGet, "/protected", nil)
	request.Header.Set("Authorization", "Bearer "+tampered)
	response := httptest.NewRecorder()

	router.ServeHTTP(response, request)

	assert.Equal(t, http.StatusUnauthorized, response.Code)
	assert.Contains(t, response.Body.String(), "AUTH_UNAUTHORIZED")
}

func TestTryUserAuthCredentialClassification(t *testing.T) {
	setupDashboardAuthMiddlewareTest(t)
	gin.SetMode(gin.TestMode)

	patUser := createMiddlewarePATUser(t, "optional-pat-user", "optional.pat.with-dots")
	internalUser := createMiddlewarePATUser(t, "optional-session-user", "unrelated-pat")
	scopedPAT, _ := createMiddlewareScopedToken(t, patUser.Id, 0, "profile:read")
	now := time.Now().Unix()
	session := &model.UserSession{
		SID:             "optional-auth-session",
		UserID:          internalUser.Id,
		Version:         1,
		UserAuthVersion: internalUser.AuthVersion,
		Status:          model.UserSessionStatusActive,
		RefreshHash:     "refresh-hash",
		LoginMethod:     "password",
		LastActiveAt:    now,
		ExpiresAt:       now + 3600,
	}
	require.NoError(t, model.CreateUserSession(session))
	identity := service.AuthIdentity{
		UserID:          internalUser.Id,
		SessionID:       session.SID,
		UserAuthVersion: session.UserAuthVersion,
		SessionVersion:  session.Version,
	}
	accessToken, _, err := service.IssueAccessToken(identity)
	require.NoError(t, err)
	require.NoError(t, model.DB.AutoMigrate(&model.AuthFlow{}))
	binding, err := service.BindVerificationOperation(service.VerificationOperation{Scope: "channel.key.read", Context: []byte(`{"channel_id":123}`)})
	require.NoError(t, err)
	securityProof, _, err := service.IssueSecurityProof(identity, "2fa", binding)
	require.NoError(t, err)
	externalToken, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"iss": "external-issuer",
		"aud": "external-audience",
		"exp": time.Now().Add(time.Minute).Unix(),
	}).SignedString([]byte("external-secret"))
	require.NoError(t, err)

	router := gin.New()
	router.GET("/optional", TryUserAuth(), func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{
			"id":               c.GetInt("id"),
			"use_access_token": c.GetBool("use_access_token"),
		})
	})

	tests := []struct {
		name          string
		token         string
		wantStatus    int
		wantUserID    int
		wantPAT       bool
		wantErrorCode string
	}{
		{name: "no authorization header", wantStatus: http.StatusOK},
		{name: "opaque unmatched credential", token: "opaque-relay-key", wantStatus: http.StatusOK},
		{name: "dotted unmatched credential", token: "ordinary.key.with-dots", wantStatus: http.StatusOK},
		{name: "third party jwt", token: externalToken, wantStatus: http.StatusOK},
		{name: "valid pat", token: "optional.pat.with-dots", wantStatus: http.StatusOK, wantUserID: patUser.Id, wantPAT: true},
		{name: "scoped pat outside its grant stays anonymous", token: scopedPAT, wantStatus: http.StatusOK},
		{name: "valid internal access jwt", token: accessToken, wantStatus: http.StatusOK, wantUserID: internalUser.Id},
		{name: "expired internal access jwt", token: issueExpiredDashboardAccessToken(t, identity), wantStatus: http.StatusUnauthorized, wantErrorCode: "AUTH_TOKEN_EXPIRED"},
		{name: "tampered internal access jwt", token: tamperDashboardToken(accessToken), wantStatus: http.StatusUnauthorized, wantErrorCode: "AUTH_UNAUTHORIZED"},
		{name: "security proof used as access", token: securityProof, wantStatus: http.StatusUnauthorized, wantErrorCode: "AUTH_UNAUTHORIZED"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodGet, "/optional", nil)
			if test.token != "" {
				request.Header.Set("Authorization", "Bearer "+test.token)
			}
			response := httptest.NewRecorder()
			router.ServeHTTP(response, request)
			assert.Equal(t, test.wantStatus, response.Code)
			if test.wantErrorCode != "" {
				assert.Contains(t, response.Body.String(), test.wantErrorCode)
				return
			}
			var body struct {
				ID             int  `json:"id"`
				UseAccessToken bool `json:"use_access_token"`
			}
			require.NoError(t, common.Unmarshal(response.Body.Bytes(), &body))
			assert.Equal(t, test.wantUserID, body.ID)
			assert.Equal(t, test.wantPAT, body.UseAccessToken)
		})
	}

	requiredRouter := gin.New()
	requiredRouter.GET("/required", UserAuth(), func(c *gin.Context) { c.Status(http.StatusNoContent) })
	requiredRequest := httptest.NewRequest(http.MethodGet, "/required", nil)
	requiredRequest.Header.Set("Authorization", "Bearer ordinary-unmatched-key")
	requiredResponse := httptest.NewRecorder()
	requiredRouter.ServeHTTP(requiredResponse, requiredRequest)
	assert.Equal(t, http.StatusUnauthorized, requiredResponse.Code, "required dashboard authentication must not adopt optional-auth fallback semantics")

	var patUserQueries int
	forcedCacheError := errors.New("forced PAT user cache lookup failure")
	const callbackName = "test:optional-auth-pat-user-cache-failure"
	require.NoError(t, model.DB.Callback().Query().Before("gorm:query").Register(callbackName, func(tx *gorm.DB) {
		if tx.Statement.Table != "users" {
			return
		}
		patUserQueries++
		if patUserQueries == 2 {
			tx.AddError(forcedCacheError)
		}
	}))
	cacheFailureRequest := httptest.NewRequest(http.MethodGet, "/optional", nil)
	cacheFailureRequest.Header.Set("Authorization", "Bearer optional.pat.with-dots")
	cacheFailureResponse := httptest.NewRecorder()
	router.ServeHTTP(cacheFailureResponse, cacheFailureRequest)
	model.DB.Callback().Query().Remove(callbackName)
	assert.Equal(t, http.StatusInternalServerError, cacheFailureResponse.Code)
	assert.Contains(t, cacheFailureResponse.Body.String(), "AUTH_INTERNAL_ERROR")

	sqlDB, err := model.DB.DB()
	require.NoError(t, err)
	require.NoError(t, sqlDB.Close())
	databaseFailureRequest := httptest.NewRequest(http.MethodGet, "/optional", nil)
	databaseFailureRequest.Header.Set("Authorization", "Bearer database-failure-key")
	databaseFailureResponse := httptest.NewRecorder()
	router.ServeHTTP(databaseFailureResponse, databaseFailureRequest)
	assert.Equal(t, http.StatusInternalServerError, databaseFailureResponse.Code)
	assert.Contains(t, databaseFailureResponse.Body.String(), "AUTH_INTERNAL_ERROR")
}

func createMiddlewareScopedToken(t *testing.T, userID int, expiresAt int64, scopes ...string) (string, *model.UserAccessToken) {
	t.Helper()
	suffix, err := common.GenerateRandomCharsKey(43)
	require.NoError(t, err)
	raw := model.AccessTokenPrefix + suffix
	token := &model.UserAccessToken{Name: "middleware token", TokenHash: model.AccessTokenFingerprint(raw), TokenHint: model.AccessTokenHint(raw), ExpiresAt: expiresAt}
	require.NoError(t, token.SetScopes(scopes))
	require.NoError(t, model.CreateUserAccessToken(userID, token, service.AccessTokenMaxPerUser))
	return raw, token
}

func middlewareBearerRequest(router *gin.Engine, path, token string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(http.MethodGet, path, nil)
	request.Header.Set("Authorization", "Bearer "+token)
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)
	return response
}

func TestUserAuthAppliesAccessTokenRouteRules(t *testing.T) {
	setupDashboardAuthMiddlewareTest(t)
	gin.SetMode(gin.TestMode)
	wasMaster := common.IsMasterNode
	common.IsMasterNode = true
	t.Cleanup(func() { common.IsMasterNode = wasMaster })
	require.NoError(t, model.DB.AutoMigrate(&model.CasbinRule{}, &model.AuthzRole{}))
	require.NoError(t, authz.Init(model.DB))
	// The channel router declares this rule when it registers the route.
	DeclareAccessTokenPermissionRoute(http.MethodGet, "/api/channel/", authz.ChannelRead)

	legacy := "middleware-legacy-token"
	admin := createMiddlewarePATUser(t, "route-rule-admin", legacy)
	require.NoError(t, model.DB.Model(admin).Update("role", common.RoleAdminUser).Error)
	profile, _ := createMiddlewareScopedToken(t, admin.Id, 0, "profile:read")
	channel, _ := createMiddlewareScopedToken(t, admin.Id, time.Now().Unix()+3600, "channel:read")
	expired, _ := createMiddlewareScopedToken(t, admin.Id, time.Now().Unix()-1, "profile:read")

	ok := func(c *gin.Context) { c.JSON(http.StatusOK, gin.H{"id": c.GetInt("id")}) }
	router := gin.New()
	router.GET("/api/user/self", UserAuth(), ok)
	router.GET("/api/user/access_tokens", UserAuth(), ok)
	router.GET("/api/undeclared", UserAuth(), ok)
	router.GET("/api/channel/", AdminAuth(), RequirePermission(authz.ChannelRead), ok)
	router.GET("/api/pricing", TryUserAuth(), ok)

	for _, test := range []struct {
		name, path, token, code, reason string
		status                          int
	}{
		{name: "granted scope on a never expiring token", path: "/api/user/self", token: profile, status: http.StatusOK},
		{name: "missing scope", path: "/api/user/self", token: channel, status: http.StatusForbidden, code: "ACCESS_TOKEN_SCOPE_DENIED", reason: "scope_denied"},
		{name: "undeclared route", path: "/api/undeclared", token: profile, status: http.StatusForbidden, code: "ACCESS_TOKEN_ROUTE_UNDECLARED", reason: "route_undeclared"},
		{name: "session route", path: "/api/user/access_tokens", token: profile, status: http.StatusForbidden, code: "AUTH_SESSION_REQUIRED", reason: "session_required"},
		{name: "permission route with its scope", path: "/api/channel/", token: channel, status: http.StatusOK},
		{name: "permission route without its scope", path: "/api/channel/", token: profile, status: http.StatusForbidden, code: "ACCESS_TOKEN_SCOPE_DENIED", reason: "scope_denied"},
		{name: "expired token", path: "/api/user/self", token: expired, status: http.StatusUnauthorized, code: "ACCESS_TOKEN_EXPIRED", reason: "expired"},
		{name: "legacy token before the deadline", path: "/api/user/self", token: legacy, status: http.StatusOK},
		{name: "legacy token on a session route", path: "/api/user/access_tokens", token: legacy, status: http.StatusForbidden, code: "AUTH_SESSION_REQUIRED", reason: "session_required"},
	} {
		t.Run(test.name, func(t *testing.T) {
			response := middlewareBearerRequest(router, test.path, test.token)
			assert.Equal(t, test.status, response.Code, response.Body.String())
			if test.code != "" {
				assert.Contains(t, response.Body.String(), `"code":"`+test.code+`"`)
			}
			var audit model.AuditLog
			require.NoError(t, model.LOG_DB.Where("category = ?", model.AuditCategoryAccessToken).Order("id desc").First(&audit).Error)
			assert.Equal(t, model.AccessTokenFingerprint(test.token), audit.TokenRef)
			assert.Equal(t, test.status, audit.Status)
			if test.reason == "" {
				return
			}
			require.NotNil(t, audit.Other.Op)
			params, err := common.Marshal(audit.Other.Op.Params)
			require.NoError(t, err)
			assert.Contains(t, string(params), `"failure_reason":"`+test.reason+`"`)
			if test.code == "ACCESS_TOKEN_SCOPE_DENIED" {
				assert.Contains(t, string(params), `"required_scope":"`)
			}
		})
	}

	// The token grant never widens the account: revoking the Casbin permission
	// rejects a token that still carries the scope.
	require.NoError(t, authz.SetUserPermissions(admin.Id, authz.PermissionsMap{authz.ResourceChannel: {authz.ActionRead: false}}))
	response := middlewareBearerRequest(router, "/api/channel/", channel)
	assert.Equal(t, http.StatusForbidden, response.Code)
	assert.NotContains(t, response.Body.String(), "ACCESS_TOKEN_SCOPE_DENIED")

	require.NoError(t, model.DB.Model(admin).Update("status", common.UserStatusDisabled).Error)
	response = middlewareBearerRequest(router, "/api/user/self", profile)
	assert.Equal(t, http.StatusUnauthorized, response.Code)
	assert.Contains(t, response.Body.String(), `"code":"AUTH_USER_DISABLED"`)
	require.NoError(t, model.DB.Model(admin).Update("status", common.UserStatusEnabled).Error)
	assert.Equal(t, http.StatusOK, middlewareBearerRequest(router, "/api/user/self", profile).Code, "disabling a user keeps the token")

	require.NoError(t, model.DB.Model(&model.Option{}).Where(&model.Option{Key: "LegacyAccessTokenRetireAt"}).Update("value", fmt.Sprint(time.Now().Unix()-1)).Error)
	require.NoError(t, model.EnsureLegacyAccessTokenRetireAt(time.Now().Unix()))
	response = middlewareBearerRequest(router, "/api/user/self", legacy)
	assert.Equal(t, http.StatusUnauthorized, response.Code)
	assert.Contains(t, response.Body.String(), `"code":"ACCESS_TOKEN_LEGACY_RETIRED"`)
	response = middlewareBearerRequest(router, "/api/pricing", legacy)
	assert.Equal(t, http.StatusOK, response.Code)
	assert.JSONEq(t, `{"id":0}`, response.Body.String(), "optional authentication treats a retired token as anonymous")
	assert.Equal(t, http.StatusOK, middlewareBearerRequest(router, "/api/user/self", profile).Code, "the deadline only retires legacy tokens")
}

func TestIFLinkAccessTokenRulesPreserveScopeAndRoleBoundaries(t *testing.T) {
	setupDashboardAuthMiddlewareTest(t)
	admin := createMiddlewarePATUser(t, "iflink-scope-admin", "iflink-scope-legacy")
	root := createMiddlewarePATUser(t, "iflink-scope-root", "iflink-root-legacy")
	require.NoError(t, model.DB.Model(admin).Update("role", common.RoleAdminUser).Error)
	require.NoError(t, model.DB.Model(root).Update("role", common.RoleRootUser).Error)
	read, _ := createMiddlewareScopedToken(t, admin.Id, 0, "wallet:read", "billing:read", "redemption:read")
	write, _ := createMiddlewareScopedToken(t, admin.Id, 0, "wallet:write", "billing:write", "redemption:write", "api_key:write", "api_key:reveal")
	rootRead, _ := createMiddlewareScopedToken(t, root.Id, 0, "billing:read")
	rootWrite, _ := createMiddlewareScopedToken(t, root.Id, 0, "billing:write")
	ordinary := createMiddlewarePATUser(t, "iflink-price-user", "iflink-price-legacy")
	ordinaryWrite, _ := createMiddlewareScopedToken(t, ordinary.Id, 0, "billing:write")
	for _, tc := range []struct {
		name, method, route, path, token string
		auth                             gin.HandlerFunc
		status                           int
	}{
		{"orders read", http.MethodGet, "/api/subscription/self/orders", "/api/subscription/self/orders", read, UserAuth(), http.StatusNoContent},
		{"read cannot pay", http.MethodPost, "/api/subscription/iflinkpay/pay", "/api/subscription/iflinkpay/pay", read, UserAuth(), http.StatusForbidden},
		{"wallet write can pay", http.MethodPost, "/api/subscription/iflinkpay/pay", "/api/subscription/iflinkpay/pay", write, UserAuth(), http.StatusNoContent},
		{"read cannot edit product price", http.MethodPost, "/api/subscription/admin/product-prices", "/api/subscription/admin/product-prices", read, AdminAuth(), http.StatusForbidden},
		{"billing write can edit product price", http.MethodPost, "/api/subscription/admin/product-prices", "/api/subscription/admin/product-prices", write, AdminAuth(), http.StatusNoContent},
		{"billing read can view product book", http.MethodGet, "/api/subscription/admin/plans/:id/prices", "/api/subscription/admin/plans/41/prices", read, AdminAuth(), http.StatusNoContent},
		{"billing read cannot publish product book", http.MethodPost, "/api/subscription/admin/plans/:id/prices", "/api/subscription/admin/plans/41/prices", read, AdminAuth(), http.StatusForbidden},
		{"billing write can publish product book", http.MethodPost, "/api/subscription/admin/plans/:id/prices", "/api/subscription/admin/plans/41/prices", write, AdminAuth(), http.StatusNoContent},
		{"billing read cannot toggle product price", http.MethodPatch, "/api/subscription/admin/plans/:id/prices/:price_id", "/api/subscription/admin/plans/41/prices/1", read, AdminAuth(), http.StatusForbidden},
		{"billing write can toggle product price", http.MethodPatch, "/api/subscription/admin/plans/:id/prices/:price_id", "/api/subscription/admin/plans/41/prices/1", write, AdminAuth(), http.StatusNoContent},
		{"ordinary user cannot toggle product price", http.MethodPatch, "/api/subscription/admin/plans/:id/prices/:price_id", "/api/subscription/admin/plans/41/prices/1", ordinaryWrite, AdminAuth(), http.StatusForbidden},
		{"anonymous cannot toggle product price", http.MethodPatch, "/api/subscription/admin/plans/:id/prices/:price_id", "/api/subscription/admin/plans/41/prices/1", "", AdminAuth(), http.StatusUnauthorized},
		{"ordinary user cannot publish product book", http.MethodPost, "/api/subscription/admin/plans/:id/prices", "/api/subscription/admin/plans/41/prices", ordinaryWrite, AdminAuth(), http.StatusForbidden},
		{"anonymous cannot view product book", http.MethodGet, "/api/subscription/admin/plans/:id/prices", "/api/subscription/admin/plans/41/prices", "", AdminAuth(), http.StatusUnauthorized},
		{"read cannot create redemption batch", http.MethodPost, "/api/redemption/batches", "/api/redemption/batches", read, AdminAuth(), http.StatusForbidden},
		{"write can create redemption batch", http.MethodPost, "/api/redemption/batches", "/api/redemption/batches", write, AdminAuth(), http.StatusNoContent},
		{"admin cannot review refund", http.MethodPost, "/api/billing-refund/:id/review", "/api/billing-refund/1/review", write, RootAuth(), http.StatusForbidden},
		{"root read cannot review refund", http.MethodPost, "/api/billing-refund/:id/review", "/api/billing-refund/1/review", rootRead, RootAuth(), http.StatusForbidden},
		{"root write can review refund", http.MethodPost, "/api/billing-refund/:id/review", "/api/billing-refund/1/review", rootWrite, RootAuth(), http.StatusNoContent},
		{"PAT cannot rotate plaintext key", http.MethodPost, "/api/token/:id/rotate", "/api/token/1/rotate", write, UserAuth(), http.StatusForbidden},
		{"legacy PAT cannot rotate plaintext key", http.MethodPost, "/api/token/:id/rotate", "/api/token/1/rotate", "iflink-scope-legacy", UserAuth(), http.StatusForbidden},
	} {
		t.Run(tc.name, func(t *testing.T) {
			router := gin.New()
			router.Handle(tc.method, tc.route, tc.auth, func(c *gin.Context) { c.Status(http.StatusNoContent) })
			request := httptest.NewRequest(tc.method, tc.path, nil)
			request.Header.Set("Authorization", "Bearer "+tc.token)
			response := httptest.NewRecorder()
			router.ServeHTTP(response, request)
			assert.Equal(t, tc.status, response.Code, response.Body.String())
		})
	}
}

func TestAccessTokenIdentityAndSingleLookup(t *testing.T) {
	setupDashboardAuthMiddlewareTest(t)
	gin.SetMode(gin.TestMode)
	legacy := "middleware-identity-legacy"
	user := createMiddlewarePATUser(t, "identity-user", legacy)
	scoped, token := createMiddlewareScopedToken(t, user.Id, 0, "profile:read")

	router := gin.New()
	router.Use(AccessTokenAudit())
	router.GET("/api/user/self", UserAuth(), func(c *gin.Context) {
		_, session := GetSessionAuthIdentity(c)
		identity, stepUp := GetStepUpIdentity(c)
		c.JSON(http.StatusOK, gin.H{"session": session, "step_up": stepUp, "identity": identity})
	})

	var queries []string
	const callbackName = "test:access-token-lookup-count"
	require.NoError(t, model.DB.Callback().Query().After("gorm:query").Register(callbackName, func(tx *gorm.DB) {
		queries = append(queries, tx.Statement.Table+" "+tx.Statement.SQL.String())
	}))
	t.Cleanup(func() { model.DB.Callback().Query().Remove(callbackName) })
	countQueries := func(table, fragment string) int {
		count := 0
		for _, query := range queries {
			if strings.HasPrefix(query, table+" ") && strings.Contains(query, fragment) {
				count++
			}
		}
		return count
	}

	for _, test := range []struct {
		name, token string
		stepUp      bool
		tokenTable  int
		legacyQuery int
	}{
		{name: "scoped token", token: scoped, stepUp: true, tokenTable: 1},
		{name: "legacy token", token: legacy, legacyQuery: 1},
	} {
		t.Run(test.name, func(t *testing.T) {
			queries = nil
			response := middlewareBearerRequest(router, "/api/user/self", test.token)
			require.Equal(t, http.StatusOK, response.Code, response.Body.String())
			var body struct {
				Session  bool                 `json:"session"`
				StepUp   bool                 `json:"step_up"`
				Identity service.AuthIdentity `json:"identity"`
			}
			require.NoError(t, common.Unmarshal(response.Body.Bytes(), &body))
			assert.False(t, body.Session, "an access token is never a browser session")
			assert.Equal(t, test.stepUp, body.StepUp)
			if test.stepUp {
				assert.Equal(t, service.AuthIdentity{UserID: user.Id, SessionID: model.AccessTokenSessionID(token.Id), UserAuthVersion: user.AuthVersion, SessionVersion: model.AccessTokenSessionVersion}, body.Identity)
			}
			// The access audit and authentication share one lookup: the
			// credential query plus the owner's user row.
			assert.Len(t, queries, 2)
			assert.Equal(t, test.tokenTable, countQueries("user_access_tokens", "token_hash"))
			assert.Equal(t, test.legacyQuery, countQueries("users", "access_token = "))
		})
	}
}

func TestAPIKeyFromWebSocketSubprotocol(t *testing.T) {
	tests := []struct {
		name      string
		protocols string
		wantKey   string
		wantOK    bool
	}{
		{
			name:      "responses protocol only",
			protocols: "responses",
			wantOK:    false,
		},
		{
			name:      "realtime protocol only",
			protocols: "realtime",
			wantOK:    false,
		},
		{
			name:      "responses with insecure key",
			protocols: "responses, openai-insecure-api-key.sk-test",
			wantKey:   "sk-test",
			wantOK:    true,
		},
		{
			name:      "realtime with beta and insecure key",
			protocols: "realtime, openai-insecure-api-key.sk-realtime, openai-beta.realtime-v1",
			wantKey:   "sk-realtime",
			wantOK:    true,
		},
		{
			name:      "empty insecure key",
			protocols: "responses, openai-insecure-api-key.",
			wantOK:    false,
		},
		{
			name:      "bare insecure marker is not a key",
			protocols: "openai-insecure-api-key",
			wantOK:    false,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			gotKey, gotOK := apiKeyFromWebSocketSubprotocol(tt.protocols)
			assert.Equal(t, tt.wantOK, gotOK)
			assert.Equal(t, tt.wantKey, gotKey)
		})
	}
}

func TestApplyWebSocketSubprotocolAuthorizationDoesNotOverrideProtocolOnly(t *testing.T) {
	header := http.Header{}
	header.Set("Authorization", "Bearer sk-original")
	header.Set("Sec-WebSocket-Protocol", "responses")
	header.Add("Sec-WebSocket-Protocol", "openai-beta.realtime-v1")

	assert.False(t, applyWebSocketSubprotocolAuthorization(header))
	assert.Equal(t, "Bearer sk-original", header.Get("Authorization"))
}

func TestApplyWebSocketSubprotocolAuthorizationOverridesWithInsecureKey(t *testing.T) {
	header := http.Header{}
	header.Set("Authorization", "Bearer sk-original")
	header.Set("Sec-WebSocket-Protocol", "responses, openai-insecure-api-key.sk-from-protocol")

	assert.True(t, applyWebSocketSubprotocolAuthorization(header))
	assert.Equal(t, "Bearer sk-from-protocol", header.Get("Authorization"))
}

func TestApplyWebSocketSubprotocolAuthorizationReadsRepeatedHeaders(t *testing.T) {
	header := http.Header{}
	header.Set("Authorization", "Bearer sk-original")
	header.Add("Sec-WebSocket-Protocol", "responses")
	header.Add("Sec-WebSocket-Protocol", "openai-insecure-api-key.sk-later-field")

	assert.True(t, applyWebSocketSubprotocolAuthorization(header))
	assert.Equal(t, "Bearer sk-later-field", header.Get("Authorization"))
}

const adminM2MTestResource = "https://token.example.test/admin-api"

// adminM2MTestIssuer stands in for Logto: it serves /oidc/jwks and signs
// admin M2M access tokens with the keys listed there.
type adminM2MTestIssuer struct {
	server      *httptest.Server
	rsaKey      *rsa.PrivateKey
	ecKey       *ecdsa.PrivateKey
	jwksFetches atomic.Int32
}

func newAdminM2MTestIssuer(t *testing.T) *adminM2MTestIssuer {
	t.Helper()
	rsaKey, err := rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)
	ecKey, err := ecdsa.GenerateKey(elliptic.P384(), rand.Reader)
	require.NoError(t, err)
	ecPublic, err := ecKey.PublicKey.ECDH()
	require.NoError(t, err)
	point := ecPublic.Bytes() // 0x04 || X || Y
	encode := base64.RawURLEncoding.EncodeToString
	jwks, err := common.Marshal(map[string]any{"keys": []map[string]any{
		{"kty": "RSA", "kid": "rsa", "alg": "RS256", "use": "sig", "n": encode(rsaKey.N.Bytes()), "e": encode(big.NewInt(int64(rsaKey.E)).Bytes())},
		{"kty": "EC", "kid": "ec", "alg": "ES384", "use": "sig", "crv": "P-384", "x": encode(point[1:49]), "y": encode(point[49:])},
	}})
	require.NoError(t, err)
	issuer := &adminM2MTestIssuer{rsaKey: rsaKey, ecKey: ecKey}
	issuer.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/oidc/jwks" {
			http.NotFound(w, r)
			return
		}
		issuer.jwksFetches.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(jwks)
	}))
	t.Cleanup(issuer.server.Close)
	return issuer
}

// token signs RS256 claims of a valid platform token after edit changes them.
func (issuer *adminM2MTestIssuer) token(t *testing.T, edit func(jwt.MapClaims)) string {
	t.Helper()
	return issuer.sign(t, jwt.SigningMethodRS256, "rsa", issuer.rsaKey, edit)
}

func (issuer *adminM2MTestIssuer) sign(t *testing.T, method jwt.SigningMethod, kid string, key any, edit func(jwt.MapClaims)) string {
	t.Helper()
	now := time.Now()
	claims := jwt.MapClaims{
		"iss": issuer.server.URL + "/oidc", "aud": adminM2MTestResource, "sub": "platform-client",
		"client_id": "platform-client", "scope": "user:read user:write channel:read channel:operate",
		"iat": now.Unix(), "exp": now.Add(time.Hour).Unix(), "jti": common.NewRequestId(),
	}
	if edit != nil {
		edit(claims)
	}
	token := jwt.NewWithClaims(method, claims)
	if kid != "" {
		token.Header["kid"] = kid
	}
	signed, err := token.SignedString(key)
	require.NoError(t, err)
	return signed
}

func setupAdminM2MTest(t *testing.T) *adminM2MTestIssuer {
	t.Helper()
	setupDashboardAuthMiddlewareTest(t)
	gin.SetMode(gin.TestMode)
	wasMaster := common.IsMasterNode
	common.IsMasterNode = true
	t.Cleanup(func() { common.IsMasterNode = wasMaster })
	require.NoError(t, model.DB.AutoMigrate(&model.CasbinRule{}, &model.AuthzRole{}))
	require.NoError(t, authz.Init(model.DB))
	issuer := newAdminM2MTestIssuer(t)
	require.NoError(t, service.ConfigureAdminM2M(service.AdminM2MConfig{
		Endpoint: issuer.server.URL, Resource: adminM2MTestResource, ClientIDs: []string{"console-client", "platform-client"},
	}, issuer.server.Client()))
	t.Cleanup(func() { require.NoError(t, service.ConfigureAdminM2M(service.AdminM2MConfig{}, nil)) })
	return issuer
}

func createMiddlewareOidcUser(t *testing.T, username, subject string, role int) *model.User {
	t.Helper()
	user := &model.User{
		Username: username, Password: "password-placeholder", Role: role, Status: common.UserStatusEnabled,
		Group: "default", OidcId: subject, AuthVersion: 1, AffCode: "middleware-aff-" + username,
	}
	require.NoError(t, model.DB.Create(user).Error)
	return user
}

func adminM2MRequest(router *gin.Engine, method, path, token, actor string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(method, path, nil)
	request.Header.Set("Authorization", "Bearer "+token)
	if actor != "" {
		request.Header.Set("X-IFLink-Actor-Subject", actor)
	}
	request.Header.Set("X-Request-Id", "11111111-2222-4333-8444-555555555555")
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)
	return response
}

func TestAdminM2MTokenActsForLinkedUser(t *testing.T) {
	issuer := setupAdminM2MTest(t)
	admin := createMiddlewareOidcUser(t, "m2m-admin", "logto-admin", common.RoleAdminUser)
	createMiddlewareOidcUser(t, "m2m-member", "logto-member", common.RoleCommonUser)
	disabled := createMiddlewareOidcUser(t, "m2m-disabled", "logto-disabled", common.RoleAdminUser)
	require.NoError(t, model.DB.Model(disabled).Update("status", common.UserStatusDisabled).Error)
	createMiddlewareOidcUser(t, "m2m-twin-a", "logto-twin", common.RoleAdminUser)
	createMiddlewareOidcUser(t, "m2m-twin-b", "logto-twin", common.RoleAdminUser)
	DeclareAccessTokenPermissionRoute(http.MethodGet, "/api/channel/", authz.ChannelRead)
	DeclareAccessTokenPermissionRoute(http.MethodPost, "/api/channel/:id/status", authz.ChannelOperate)

	identity := func(c *gin.Context) {
		_, session := GetSessionAuthIdentity(c)
		_, stepUp := GetStepUpIdentity(c)
		c.JSON(http.StatusOK, gin.H{"success": true, "id": c.GetInt("id"), "session": session, "step_up": stepUp})
	}
	router := gin.New()
	router.Use(AccessTokenAudit())
	router.GET("/api/user/", AdminAuth(), identity)
	router.GET("/api/undeclared", AdminAuth(), identity)
	router.GET("/api/user/access_tokens", UserAuth(), identity)
	router.GET("/api/channel/", AdminAuth(), RequirePermission(authz.ChannelRead), identity)
	router.POST("/api/channel/:id/status", AdminAuth(), RequirePermission(authz.ChannelOperate), identity)
	router.POST("/api/user/manage", AdminAuth(), func(c *gin.Context) {
		if RequireSecurityProof(c, service.VerificationOperation{Scope: service.VerificationScopeAdminUserManage}) != nil {
			c.Status(http.StatusNoContent)
		}
	})
	router.GET("/api/token-or-user", TokenOrUserAuth(), identity)
	router.GET("/api/status", func(c *gin.Context) { c.Status(http.StatusNoContent) })
	router.GET("/api/user/self", UserAuth(), identity)
	router.GET("/api/user/sessions", UserAuth(), identity)
	router.POST("/api/token/:id/key", UserAuth(), identity)
	router.POST("/api/token/:id/rotate", UserAuth(), identity)

	otherRSA, err := rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)
	valid := issuer.token(t, nil)
	readOnly := issuer.token(t, func(claims jwt.MapClaims) { claims["scope"] = "user:read channel:read" })
	selfService := issuer.token(t, func(claims jwt.MapClaims) { claims["scope"] = "profile:read api_key:reveal api_key:write" })
	for _, test := range []struct {
		name, method, path, token, actor, code string
		status                                 int
	}{
		{name: "linked admin reads users", method: http.MethodGet, path: "/api/user/", token: valid, actor: "logto-admin", status: http.StatusOK},
		{name: "ES384 token", method: http.MethodGet, path: "/api/user/", token: issuer.sign(t, jwt.SigningMethodES384, "ec", issuer.ecKey, nil), actor: "logto-admin", status: http.StatusOK},
		{name: "expiry within the leeway", method: http.MethodGet, path: "/api/user/", token: issuer.token(t, func(claims jwt.MapClaims) {
			claims["iat"], claims["exp"] = time.Now().Add(-time.Hour).Unix(), time.Now().Add(-30*time.Second).Unix()
		}), actor: "logto-admin", status: http.StatusOK},
		{name: "expired beyond the leeway", method: http.MethodGet, path: "/api/user/", token: issuer.token(t, func(claims jwt.MapClaims) {
			claims["iat"], claims["exp"] = time.Now().Add(-time.Hour).Unix(), time.Now().Add(-2*time.Minute).Unix()
		}), actor: "logto-admin", status: http.StatusUnauthorized, code: "INVALID_ADMIN_TOKEN"},
		{name: "issued in the future", method: http.MethodGet, path: "/api/user/", token: issuer.token(t, func(claims jwt.MapClaims) { claims["iat"] = time.Now().Add(5 * time.Minute).Unix() }), actor: "logto-admin", status: http.StatusUnauthorized, code: "INVALID_ADMIN_TOKEN"},
		{name: "wrong audience", method: http.MethodGet, path: "/api/user/", token: issuer.token(t, func(claims jwt.MapClaims) { claims["aud"] = "https://accounts.example.test/api" }), actor: "logto-admin", status: http.StatusUnauthorized, code: "INVALID_ADMIN_TOKEN"},
		{name: "client not allowlisted", method: http.MethodGet, path: "/api/user/", token: issuer.token(t, func(claims jwt.MapClaims) { claims["client_id"] = "intruder-client" }), actor: "logto-admin", status: http.StatusUnauthorized, code: "INVALID_ADMIN_TOKEN"},
		{name: "symmetric algorithm", method: http.MethodGet, path: "/api/user/", token: issuer.sign(t, jwt.SigningMethodHS256, "", []byte("guessable-secret"), nil), actor: "logto-admin", status: http.StatusUnauthorized, code: "INVALID_ADMIN_TOKEN"},
		{name: "key outside the JWKS", method: http.MethodGet, path: "/api/user/", token: issuer.sign(t, jwt.SigningMethodRS256, "rsa", otherRSA, nil), actor: "logto-admin", status: http.StatusUnauthorized, code: "INVALID_ADMIN_TOKEN"},
		{name: "missing scope on a declared route", method: http.MethodGet, path: "/api/user/", token: issuer.token(t, func(claims jwt.MapClaims) { claims["scope"] = "log:read" }), actor: "logto-admin", status: http.StatusForbidden, code: "ACCESS_TOKEN_SCOPE_DENIED"},
		{name: "undeclared route", method: http.MethodGet, path: "/api/undeclared", token: valid, actor: "logto-admin", status: http.StatusForbidden, code: "ACCESS_TOKEN_ROUTE_UNDECLARED"},
		{name: "access token management needs a session", method: http.MethodGet, path: "/api/user/access_tokens", token: valid, actor: "logto-admin", status: http.StatusForbidden, code: "AUTH_SESSION_REQUIRED"},
		{name: "step-up action fails closed", method: http.MethodPost, path: "/api/user/manage", token: valid, actor: "logto-admin", status: http.StatusForbidden, code: "SECURITY_PROOF_INVALID"},
		{name: "permission route with its scope", method: http.MethodGet, path: "/api/channel/", token: valid, actor: "logto-admin", status: http.StatusOK},
		{name: "read scopes cannot change channel status", method: http.MethodPost, path: "/api/channel/7/status", token: readOnly, actor: "logto-admin", status: http.StatusForbidden, code: "ACCESS_TOKEN_SCOPE_DENIED"},
		{name: "missing actor", method: http.MethodGet, path: "/api/user/", token: valid, status: http.StatusBadRequest, code: "ACTOR_REQUIRED"},
		{name: "oversized actor", method: http.MethodGet, path: "/api/user/", token: valid, actor: strings.Repeat("s", 257), status: http.StatusBadRequest, code: "ACTOR_REQUIRED"},
		{name: "actor header with surrounding spaces", method: http.MethodGet, path: "/api/user/", token: valid, actor: "  logto-admin\t", status: http.StatusOK},
		{name: "actor not linked", method: http.MethodGet, path: "/api/user/", token: valid, actor: "logto-stranger", status: http.StatusForbidden, code: "ACTOR_NOT_LINKED"},
		{name: "actor linked to two users", method: http.MethodGet, path: "/api/user/", token: valid, actor: "logto-twin", status: http.StatusForbidden, code: "ACTOR_NOT_LINKED"},
		{name: "actor below the minimum role", method: http.MethodGet, path: "/api/user/", token: valid, actor: "logto-member", status: http.StatusForbidden, code: "AUTH_INSUFFICIENT_PRIVILEGE"},
		{name: "disabled actor", method: http.MethodGet, path: "/api/user/", token: valid, actor: "logto-disabled", status: http.StatusUnauthorized, code: "AUTH_USER_DISABLED"},
		{name: "not accepted where route rules do not apply", method: http.MethodGet, path: "/api/token-or-user", token: valid, actor: "logto-admin", status: http.StatusForbidden, code: "AUTH_SESSION_REQUIRED"},
		{name: "self-service route even with its scope", method: http.MethodGet, path: "/api/user/self", token: selfService, actor: "logto-admin", status: http.StatusForbidden, code: "AUTH_SESSION_REQUIRED"},
		{name: "session management route", method: http.MethodGet, path: "/api/user/sessions", token: selfService, actor: "logto-admin", status: http.StatusForbidden, code: "AUTH_SESSION_REQUIRED"},
		{name: "key reveal route even with its scope", method: http.MethodPost, path: "/api/token/1/key", token: selfService, actor: "logto-admin", status: http.StatusForbidden, code: "AUTH_SESSION_REQUIRED"},
		{name: "key rotation route", method: http.MethodPost, path: "/api/token/1/rotate", token: selfService, actor: "logto-admin", status: http.StatusForbidden, code: "AUTH_SESSION_REQUIRED"},
	} {
		t.Run(test.name, func(t *testing.T) {
			response := adminM2MRequest(router, test.method, test.path, test.token, test.actor)
			assert.Equal(t, test.status, response.Code, response.Body.String())
			if test.code != "" {
				assert.Contains(t, response.Body.String(), `"code":"`+test.code+`"`)
				return
			}
			assert.JSONEq(t, fmt.Sprintf(`{"success":true,"id":%d,"session":false,"step_up":false}`, admin.Id), response.Body.String(), "the actor is the request user, without a session or step-up identity")
		})
	}

	// Every request is audited for the actor and marked with the M2M client.
	require.Equal(t, http.StatusOK, adminM2MRequest(router, http.MethodGet, "/api/user/", valid, "logto-admin").Code)
	var access model.AuditLog
	require.NoError(t, model.LOG_DB.Where("category = ?", model.AuditCategoryAccessToken).Order("id desc").First(&access).Error)
	assert.Equal(t, admin.Id, access.UserId)
	assert.Equal(t, model.AuditAuthMethodAdminM2M, access.AuthMethod)
	assert.Empty(t, access.TokenRef)
	rootInfo, err := common.Marshal(access.Other.RootInfo)
	require.NoError(t, err)
	assert.JSONEq(t, `{"m2m_client_id":"platform-client","m2m_request_id":"11111111-2222-4333-8444-555555555555"}`, string(rootInfo))

	// Admin writes keep the operation audit, attributed to the actor.
	require.Equal(t, http.StatusOK, adminM2MRequest(router, http.MethodPost, "/api/channel/7/status", valid, "logto-admin").Code)
	var operation model.AuditLog
	require.NoError(t, model.LOG_DB.Where("category = ?", model.AuditCategoryOperation).Order("id desc").First(&operation).Error)
	assert.Equal(t, admin.Id, operation.UserId)
	assert.Equal(t, model.AuditAuthMethodAdminM2M, operation.AuthMethod)
	require.NotNil(t, operation.Other.AdminInfo)
	assert.Equal(t, model.AuditAuthMethodAdminM2M, operation.Other.AdminInfo.AuthMethod)
	assert.Contains(t, operation.Other.RootInfo, "m2m_client_id")

	// A token signed with an unknown key makes the server refetch the JWKS, but
	// only once route authentication runs: public routes never verify it.
	forged := issuer.sign(t, jwt.SigningMethodRS256, "rotated", otherRSA, nil)
	var auditsBefore, auditsAfter int64
	require.NoError(t, model.LOG_DB.Model(&model.AuditLog{}).Count(&auditsBefore).Error)
	fetches := issuer.jwksFetches.Load()
	assert.Equal(t, http.StatusNoContent, adminM2MRequest(router, http.MethodGet, "/api/status", forged, "logto-admin").Code)
	assert.Equal(t, http.StatusNoContent, adminM2MRequest(router, http.MethodGet, "/api/status", valid, "logto-admin").Code)
	assert.Equal(t, fetches, issuer.jwksFetches.Load())
	require.NoError(t, model.LOG_DB.Model(&model.AuditLog{}).Count(&auditsAfter).Error)
	assert.Equal(t, auditsBefore, auditsAfter)
	assert.Equal(t, http.StatusUnauthorized, adminM2MRequest(router, http.MethodGet, "/api/user/", forged, "logto-admin").Code)
	assert.Equal(t, fetches, issuer.jwksFetches.Load(), "an unknown key id reuses the cached keys inside the refresh window")

	// Revoking the actor's Casbin permission rejects a token that still carries the scope.
	require.NoError(t, authz.SetUserPermissions(admin.Id, authz.PermissionsMap{authz.ResourceChannel: {authz.ActionRead: false}}))
	response := adminM2MRequest(router, http.MethodGet, "/api/channel/", valid, "logto-admin")
	assert.Equal(t, http.StatusForbidden, response.Code)
	assert.NotContains(t, response.Body.String(), "ACCESS_TOKEN_SCOPE_DENIED")
}

func TestAdminM2MDisabledUnlessFullyConfigured(t *testing.T) {
	issuer := setupAdminM2MTest(t)
	createMiddlewareOidcUser(t, "m2m-env-admin", "logto-env-admin", common.RoleAdminUser)
	router := gin.New()
	router.Use(AccessTokenAudit())
	router.GET("/api/user/", AdminAuth(), func(c *gin.Context) { c.Status(http.StatusNoContent) })
	token := issuer.token(t, nil)

	t.Setenv("LOGTO_ENDPOINT", issuer.server.URL)
	t.Setenv("ADMIN_API_RESOURCE", "")
	t.Setenv("ADMIN_M2M_ALLOWED_CLIENT_IDS", " console-client , platform-client ")
	require.NoError(t, service.InitAdminM2M())
	response := adminM2MRequest(router, http.MethodGet, "/api/user/", token, "logto-env-admin")
	assert.Equal(t, http.StatusUnauthorized, response.Code)
	assert.Contains(t, response.Body.String(), `"code":"AUTH_UNAUTHORIZED"`, "a disabled kind leaves the token an unknown credential")
	var audits int64
	require.NoError(t, model.LOG_DB.Model(&model.AuditLog{}).Count(&audits).Error)
	assert.Zero(t, audits)

	t.Setenv("ADMIN_API_RESOURCE", adminM2MTestResource)
	require.NoError(t, service.InitAdminM2M())
	assert.Equal(t, http.StatusNoContent, adminM2MRequest(router, http.MethodGet, "/api/user/", token, "logto-env-admin").Code)

	t.Setenv("LOGTO_ENDPOINT", "http://logto.example.test")
	assert.Error(t, service.InitAdminM2M(), "a plaintext JWKS endpoint off loopback is refused")
}

func TestAdminM2MRefetchesSigningKeysAtMostOncePerWindow(t *testing.T) {
	issuer := setupAdminM2MTest(t)
	createMiddlewareOidcUser(t, "m2m-throttle-admin", "logto-throttle", common.RoleAdminUser)
	router := gin.New()
	router.Use(AccessTokenAudit())
	router.GET("/api/user/", AdminAuth(), func(c *gin.Context) { c.Status(http.StatusNoContent) })

	otherRSA, err := rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)
	forged := issuer.sign(t, jwt.SigningMethodRS256, "rotated", otherRSA, nil)
	for range 5 {
		assert.Equal(t, http.StatusUnauthorized, adminM2MRequest(router, http.MethodGet, "/api/user/", forged, "logto-throttle").Code)
	}
	assert.Equal(t, int32(1), issuer.jwksFetches.Load(), "at most one fetch starts per window")

	assert.Equal(t, http.StatusNoContent, adminM2MRequest(router, http.MethodGet, "/api/user/", issuer.token(t, nil), "logto-throttle").Code)
	assert.Equal(t, int32(1), issuer.jwksFetches.Load(), "a key from the fetched set verifies without another fetch")
}
