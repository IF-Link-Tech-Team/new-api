package controller

import (
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/golang-jwt/jwt/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/schema"
)

const (
	profileTestIssuer   = "https://auth.example.test"
	profileTestAudience = "https://token.example.test/api/profile-stats"
	profileTestClient   = "accountsStats01"
	profileTestSubject  = "user-profile-test"
	profileTestPrefix   = "ps_profile_test_"
)

// profileTestTimestamp is 2025-12-01T00:00:00 in Asia/Shanghai (16:00Z on 11-30),
// so the bucket one hour earlier still belongs to 2025-11-30 in Shanghai.
var profileTestTimestamp = time.Date(2025, 11, 30, 16, 0, 0, 0, time.UTC).Unix()

func profileTestToken(t *testing.T, key *rsa.PrivateKey, mutate func(jwt.MapClaims)) string {
	t.Helper()
	now := time.Now()
	claims := jwt.MapClaims{
		"iss":       profileTestIssuer,
		"aud":       profileTestAudience,
		"sub":       profileTestClient,
		"client_id": profileTestClient,
		"scope":     profileStatsScope,
		"iat":       now.Unix(),
		"exp":       now.Add(5 * time.Minute).Unix(),
	}
	if mutate != nil {
		mutate(claims)
	}
	raw, err := jwt.NewWithClaims(jwt.SigningMethodRS256, claims).SignedString(key)
	require.NoError(t, err)
	return raw
}

func profileTestJWKS(t *testing.T) (*rsa.PrivateKey, *httptest.Server) {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)
	jwk := map[string]string{
		"kty": "RSA",
		"kid": "profile-test",
		"alg": "RS256",
		"use": "sig",
		"n":   base64.RawURLEncoding.EncodeToString(key.N.Bytes()),
		"e":   base64.RawURLEncoding.EncodeToString(big.NewInt(int64(key.E)).Bytes()),
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"keys": []any{jwk}})
	}))
	t.Cleanup(server.Close)
	return key, server
}

// TestProfileStatsAuthorization accepts only the configured M2M token: right
// issuer, signing key, audience, client and scope.
func TestProfileStatsAuthorization(t *testing.T) {
	gin.SetMode(gin.TestMode)
	key, jwks := profileTestJWKS(t)
	config := profileStatsConfig{
		issuer:         profileTestIssuer,
		jwksURL:        jwks.URL,
		apiResource:    profileTestAudience,
		allowedClients: map[string]bool{profileTestClient: true},
	}
	authorize := func(header string) (int, string) {
		recorder := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(recorder)
		c.Request = httptest.NewRequest(http.MethodGet, "/api/profile-stats", nil)
		if header != "" {
			c.Request.Header.Set("Authorization", header)
		}
		return authorizeProfileStatsRequest(c, config)
	}

	if status, _ := authorize("Bearer " + profileTestToken(t, key, nil)); status != 0 {
		t.Fatalf("valid token refused with %d", status)
	}
	for name, testCase := range map[string]struct {
		header string
		status int
	}{
		"missing header": {"", http.StatusUnauthorized},
		"raw token":      {profileTestToken(t, key, nil), http.StatusUnauthorized},
		"other audience": {"Bearer " + profileTestToken(t, key, func(c jwt.MapClaims) { c["aud"] = "https://accounts.example.test/api" }), http.StatusUnauthorized},
		"other issuer":   {"Bearer " + profileTestToken(t, key, func(c jwt.MapClaims) { c["iss"] = "https://evil.example.test" }), http.StatusUnauthorized},
		"expired":        {"Bearer " + profileTestToken(t, key, func(c jwt.MapClaims) { c["exp"] = time.Now().Add(-time.Minute).Unix() }), http.StatusUnauthorized},
		"other client":   {"Bearer " + profileTestToken(t, key, func(c jwt.MapClaims) { c["client_id"] = "someoneElse1" }), http.StatusForbidden},
		"missing scope":  {"Bearer " + profileTestToken(t, key, func(c jwt.MapClaims) { c["scope"] = "users:resolve" }), http.StatusForbidden},
	} {
		status, _ := authorize(testCase.header)
		assert.Equal(t, testCase.status, status, name)
	}
}

func profileTestDB(t *testing.T, dialect string) *gorm.DB {
	t.Helper()
	var driver gorm.Dialector
	switch dialect {
	case "sqlite":
		driver = sqlite.Open(":memory:")
	case "mysql":
		dsn := os.Getenv("TEST_MYSQL_DSN")
		if dsn == "" {
			t.Skip("TEST_MYSQL_DSN is not configured")
		}
		driver = mysql.Open(dsn)
	case "postgres":
		dsn := os.Getenv("TEST_POSTGRES_DSN")
		if dsn == "" {
			t.Skip("TEST_POSTGRES_DSN is not configured")
		}
		driver = postgres.Open(dsn)
	default:
		t.Fatalf("unknown dialect %s", dialect)
	}
	db, err := gorm.Open(driver, &gorm.Config{NamingStrategy: schema.NamingStrategy{TablePrefix: profileTestPrefix}})
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	previousDB, previousLogDB := model.DB, model.LOG_DB
	model.DB, model.LOG_DB = db, db
	t.Cleanup(func() {
		model.DB, model.LOG_DB = previousDB, previousLogDB
		assert.NoError(t, sqlDB.Close())
	})
	for _, table := range []any{&model.User{}, &model.CustomOAuthProvider{}, &model.UserOAuthBinding{}, &model.Log{}, &model.QuotaData{}} {
		require.NoError(t, db.Migrator().DropTable(table))
		require.NoError(t, db.AutoMigrate(table))
	}
	t.Cleanup(func() {
		for _, table := range []any{&model.User{}, &model.CustomOAuthProvider{}, &model.UserOAuthBinding{}, &model.Log{}, &model.QuotaData{}} {
			assert.NoError(t, db.Migrator().DropTable(table))
		}
	})
	return db
}

// TestProfileStatsDatabaseMatrix proves the reads work on SQLite, MySQL and
// PostgreSQL and aggregate the same way on each.
func TestProfileStatsDatabaseMatrix(t *testing.T) {
	for _, dialect := range []string{"sqlite", "mysql", "postgres"} {
		t.Run(dialect, func(t *testing.T) {
			db := profileTestDB(t, dialect)

			oidcUser := model.User{Username: "oidc-" + dialect, OidcId: profileTestSubject, AffCode: "ps-oidc-" + dialect}
			require.NoError(t, db.Create(&oidcUser).Error)
			// Bound only through the custom OAuth provider, never through oidc_id.
			bindingUser := model.User{Username: "binding-" + dialect, AffCode: "ps-bind-" + dialect}
			require.NoError(t, db.Create(&bindingUser).Error)
			provider := model.CustomOAuthProvider{Name: "IF.Link Logto", Slug: "iflink-" + dialect, Enabled: true}
			require.NoError(t, db.Create(&provider).Error)
			require.NoError(t, db.Create(&model.UserOAuthBinding{UserId: bindingUser.Id, ProviderId: provider.Id, ProviderUserId: "user-binding-" + dialect}).Error)
			deleted := model.User{Username: "deleted-" + dialect, OidcId: "user-deleted-" + dialect, AffCode: "ps-del-" + dialect}
			require.NoError(t, db.Create(&deleted).Error)
			require.NoError(t, db.Delete(&deleted).Error)

			hour := int64(3600)
			monthAgo := time.Now().Add(-31 * 24 * time.Hour).Unix()
			recent := time.Now().Add(-2 * 24 * time.Hour).Unix()
			for _, entry := range []model.Log{
				{UserId: oidcUser.Id, Type: model.LogTypeConsume, PromptTokens: 100, CompletionTokens: 40, Quota: 500, CreatedAt: recent},
				{UserId: oidcUser.Id, Type: model.LogTypeConsume, PromptTokens: 10, CompletionTokens: 5, Quota: 50, CreatedAt: monthAgo},
				{UserId: oidcUser.Id, Type: model.LogTypeTopup, PromptTokens: 9999, Quota: 9999, CreatedAt: recent},
			} {
				require.NoError(t, db.Create(&entry).Error)
			}
			// Hour buckets around the Shanghai (UTC+8) midnight of 2025-12-01.
			for _, bucket := range []model.QuotaData{
				{UserID: oidcUser.Id, CreatedAt: profileTestTimestamp - hour, Count: 2},
				{UserID: oidcUser.Id, CreatedAt: profileTestTimestamp, Count: 3},
				{UserID: oidcUser.Id, CreatedAt: profileTestTimestamp + 2*hour, Count: 1},
				{UserID: oidcUser.Id, CreatedAt: profileTestTimestamp - 30*24*hour, Count: 7},
			} {
				require.NoError(t, db.Create(&bucket).Error)
			}

			userId, linked, err := model.FindProfileUserId(profileTestSubject, "")
			require.NoError(t, err)
			assert.True(t, linked)
			assert.Equal(t, oidcUser.Id, userId)

			userId, linked, err = model.FindProfileUserId("user-binding-"+dialect, "iflink-"+dialect)
			require.NoError(t, err)
			assert.True(t, linked)
			assert.Equal(t, bindingUser.Id, userId)

			_, linked, err = model.FindProfileUserId("user-binding-"+dialect, "")
			require.NoError(t, err)
			assert.False(t, linked)
			_, linked, err = model.FindProfileUserId("user-deleted-"+dialect, "")
			require.NoError(t, err)
			assert.False(t, linked, "soft-deleted users are not linked")
			_, linked, err = model.FindProfileUserId("user-unknown-"+dialect, "")
			require.NoError(t, err)
			assert.False(t, linked)

			all, err := model.SumProfileUsage(oidcUser.Id, 0)
			require.NoError(t, err)
			assert.Equal(t, int64(2), all.Calls, "only consume logs count")
			assert.Equal(t, int64(110), all.PromptTokens)
			assert.Equal(t, int64(45), all.CompletionTokens)
			assert.Equal(t, int64(550), all.Quota)

			month, err := model.SumProfileUsage(oidcUser.Id, time.Now().Add(-3*24*time.Hour).Unix())
			require.NoError(t, err)
			assert.Equal(t, int64(1), month.Calls)
			assert.Equal(t, int64(500), month.Quota)

			daily, err := model.ProfileDailyCallCounts(oidcUser.Id, profileTestTimestamp-7*24*hour)
			require.NoError(t, err)
			assert.Equal(t, []model.ProfileDailyCalls{
				{Date: "2025-11-30", Count: 2},
				{Date: "2025-12-01", Count: 4},
			}, daily, fmt.Sprintf("%s daily buckets", dialect))
		})
	}
}
