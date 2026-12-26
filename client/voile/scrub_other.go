//go:build !windows

package main

import "github.com/egoist/mygo/ui"

func seeking(*ui.VideoPlayer) bool { return false }
