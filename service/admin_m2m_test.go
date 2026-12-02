package service

import (
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"math/big"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/golang-jwt/jwt/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// adminM2MTestJWKS serves a single RSA key and counts fetches.
func adminM2MTestJWKS(t *testing.T, key *rsa.PrivateKey) (*httptest.Server, *atomic.Int32) {
	t.Helper()
	encode := base64.RawURLEncoding.EncodeToString
	jwks, err := common.Marshal(map[string]any{"keys": []map[string]any{{
		"kty": "RSA", "kid": "k1", "alg": "RS256", "use": "sig",
		"n": encode(key.N.Bytes()), "e": encode(big.NewInt(int64(key.E)).Bytes()),
	}}})
	require.NoError(t, err)
	fetches := &atomic.Int32{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fetches.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(jwks)
	}))
	t.Cleanup(server.Close)
	return server, fetches
}

func adminM2MTestToken(t *testing.T, key any, method jwt.SigningMethod, kid string) string {
	t.Helper()
	token := jwt.NewWithClaims(method, jwt.MapClaims{"sub": "test"})
	token.Header["kid"] = kid
	signed, err := token.SignedString(key)
	require.NoError(t, err)
	return signed
}

func TestAdminM2MKeySetThrottlesRefetches(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)
	server, fetches := adminM2MTestJWKS(t, key)
	keys := newAdminM2MKeySet(server.Client(), server.URL)
	now := time.Now()
	keys.now = func() time.Time { return now }

	payload, err := keys.VerifySignature(t.Context(), adminM2MTestToken(t, key, jwt.SigningMethodRS256, "k1"))
	require.NoError(t, err)
	assert.NotEmpty(t, payload)
	assert.Equal(t, int32(1), fetches.Load())

	unknownKid, err := rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)
	forged := adminM2MTestToken(t, unknownKid, jwt.SigningMethodRS256, "rotated")
	_, err = keys.VerifySignature(t.Context(), forged)
	require.ErrorIs(t, err, errAdminM2MKeysUnavailable)
	assert.Equal(t, int32(1), fetches.Load(), "inside the window the cached keys are reused")

	now = now.Add(adminM2MKeyRefreshInterval)
	_, err = keys.VerifySignature(t.Context(), forged)
	require.Error(t, err)
	assert.Equal(t, int32(2), fetches.Load(), "the window expiry allows one more fetch")

	_, err = keys.VerifySignature(t.Context(), adminM2MTestToken(t, key, jwt.SigningMethodRS256, "k1"))
	require.NoError(t, err)
	assert.Equal(t, int32(2), fetches.Load(), "a known key never fetches")
}

func TestAdminM2MKeySetFailsClosedWithoutKeys(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	t.Cleanup(server.Close)
	keys := newAdminM2MKeySet(server.Client(), server.URL)
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)
	_, err = keys.VerifySignature(t.Context(), adminM2MTestToken(t, key, jwt.SigningMethodRS256, "k1"))
	require.ErrorIs(t, err, errAdminM2MKeysUnavailable)
}
