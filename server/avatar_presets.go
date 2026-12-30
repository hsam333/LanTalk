package main

import "strings"

// Canonical subject IDs and art-style prefixes shared with the offline frontend
// sprite atlases (52 subjects x 4 styles = 208 presets). The server never
// accepts arbitrary SVG, image paths, or remotely hosted avatar URLs.
var avatarPresetBases = []string{
	// Animals (16)
	"cat", "dog", "shiba", "fox", "bear", "panda",
	"rabbit", "penguin", "owl", "koala", "tiger", "lion",
	"otter", "squirrel", "chick", "whale",
	// Characters (12)
	"dev", "designer", "astronaut", "chef", "detective", "wizard",
	"doctor", "pilot", "robot", "ninja", "crown", "gamer",
	// Food & Plants (12)
	"coffee", "strawberry", "avocado", "peach", "watermelon", "donut",
	"cupcake", "cactus", "sunflower", "clover", "cherry", "tangerine",
	// Symbols (12)
	"rocket", "rainbow", "star", "moon", "bolt", "flame",
	"gem", "trophy", "globe", "guitar", "camera", "plane",
}

// Empty prefix = default flat pastel style (preserves bare base IDs).
var avatarPresetStyles = []string{"", "clay_", "pixel_", "anime_"}

var avatarPresets = func() map[string]struct{} {
	m := make(map[string]struct{}, len(avatarPresetBases)*len(avatarPresetStyles))
	for _, prefix := range avatarPresetStyles {
		for _, base := range avatarPresetBases {
			m[prefix+base] = struct{}{}
		}
	}
	return m
}()

func normalizeAvatarPreset(raw string) (string, bool) {
	s := strings.TrimSpace(raw)
	_, ok := avatarPresets[s]
	return s, s == "" || ok
}
