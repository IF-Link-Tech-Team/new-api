package model

import (
	"errors"
	"time"

	"gorm.io/gorm"
)

// ProfileUsage is one user's consume-log totals, read for the IF.Link
// account profile page. It only reads logs that billing already wrote.
type ProfileUsage struct {
	Calls            int64 `gorm:"column:calls"`
	PromptTokens     int64 `gorm:"column:prompt_tokens"`
	CompletionTokens int64 `gorm:"column:completion_tokens"`
	Quota            int64 `gorm:"column:quota"`
}

// ProfileDailyCalls is the number of relayed calls on one Asia/Shanghai day.
type ProfileDailyCalls struct {
	Date  string
	Count int64
}

var profileShanghai = time.FixedZone("Asia/Shanghai", 8*60*60)

// FindProfileUserId resolves the new-api user signed in with this Logto subject:
// first through the built-in OIDC login (users.oidc_id), then, when a custom
// OAuth provider slug is configured, through its binding. Soft-deleted users
// are not found.
func FindProfileUserId(subject string, oauthProviderSlug string) (int, bool, error) {
	var user User
	err := DB.Select("id").Where("oidc_id = ?", subject).First(&user).Error
	if err == nil {
		return user.Id, true, nil
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return 0, false, err
	}
	if oauthProviderSlug == "" {
		return 0, false, nil
	}
	var provider CustomOAuthProvider
	err = DB.Select("id").Where("slug = ?", oauthProviderSlug).First(&provider).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, err
	}
	var binding UserOAuthBinding
	err = DB.Select("user_id").Where("provider_id = ? AND provider_user_id = ?", provider.Id, subject).First(&binding).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, err
	}
	err = DB.Select("id").Where("id = ?", binding.UserId).First(&user).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, err
	}
	return user.Id, true, nil
}

// SumProfileUsage totals a user's consume logs since the given unix time (0 = all time).
func SumProfileUsage(userId int, since int64) (ProfileUsage, error) {
	var usage ProfileUsage
	tx := LOG_DB.Model(&Log{}).
		Select("count(*) AS calls, COALESCE(sum(prompt_tokens), 0) AS prompt_tokens, COALESCE(sum(completion_tokens), 0) AS completion_tokens, COALESCE(sum(quota), 0) AS quota").
		Where("user_id = ? AND type = ?", userId, LogTypeConsume)
	if since > 0 {
		tx = tx.Where("created_at >= ?", since)
	}
	err := tx.Scan(&usage).Error
	return usage, err
}

// ProfileDailyCallCounts reads the hourly dashboard buckets (quota_data) since
// the given unix time and sums them per Asia/Shanghai day, oldest first. The
// buckets are UTC hours, so each falls entirely inside one Shanghai day.
func ProfileDailyCallCounts(userId int, since int64) ([]ProfileDailyCalls, error) {
	var rows []struct {
		CreatedAt int64 `gorm:"column:created_at"`
		Count     int64 `gorm:"column:count"`
	}
	err := DB.Model(&QuotaData{}).
		Select("created_at, COALESCE(sum(count), 0) AS count").
		Where("user_id = ? AND created_at >= ?", userId, since).
		Group("created_at").
		Order("created_at").
		Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	days := make([]ProfileDailyCalls, 0)
	for _, row := range rows {
		if row.Count <= 0 {
			continue
		}
		date := time.Unix(row.CreatedAt, 0).In(profileShanghai).Format(time.DateOnly)
		if last := len(days) - 1; last >= 0 && days[last].Date == date {
			days[last].Count += row.Count
			continue
		}
		days = append(days, ProfileDailyCalls{Date: date, Count: row.Count})
	}
	return days, nil
}
