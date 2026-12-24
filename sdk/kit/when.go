package kit

import (
	"strings"
	"time"
)

// DayText は日時（ミリ秒）を「今日 14:32」「昨日」「12 月 9 日」の形にする。
func DayText(ms int64) string {
	t, now := time.UnixMilli(ms), time.Now()
	day := func(x time.Time) time.Time { return time.Date(x.Year(), x.Month(), x.Day(), 0, 0, 0, 0, time.Local) }
	switch {
	case day(t).Equal(day(now)):
		return "今日 " + t.Format("15:04")
	case day(t).Equal(day(now.AddDate(0, 0, -1))):
		return "昨日"
	case t.Year() == now.Year():
		return t.Format("1 月 2 日")
	}
	return t.Format("2006 年 1 月 2 日")
}

// TimeText は日時（ミリ秒）を「今日 14:32」「昨日 14:32」「12 月 9 日 14:32」の形にする。
func TimeText(ms int64) string {
	text, clock := DayText(ms), time.UnixMilli(ms).Format("15:04")
	if strings.HasSuffix(text, clock) {
		return text
	}
	return text + " " + clock
}
