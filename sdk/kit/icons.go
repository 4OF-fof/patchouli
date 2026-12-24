package kit

import "github.com/egoist/mygo/ui"

// LineIcon は 24 角の線のアイコン。shapes は svg の中身。
func LineIcon(shapes string) *ui.SVG {
	return ui.MustParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">` + shapes + `</svg>`))
}

// SolidIcon は 24 角の塗りのアイコン。
func SolidIcon(shapes string) *ui.SVG {
	return ui.MustParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">` + shapes + `</svg>`))
}

var (
	IcAlert    = LineIcon(`<path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>`)
	IcArchive  = LineIcon(`<path d="M21 8v10.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8"/><rect x="2" y="3.5" width="20" height="4.5" rx="1"/><path d="M10 12h4"/>`)
	IcAside    = LineIcon(`<rect x="3" y="3.5" width="18" height="17" rx="2.5"/><path d="M15 3.5v17"/>`)
	IcCheck    = LineIcon(`<path d="M20 6 9 17l-5-5"/>`)
	IcChevD    = LineIcon(`<path d="m6 9 6 6 6-6"/>`)
	IcChevL    = LineIcon(`<path d="m15 18-6-6 6-6"/>`)
	IcChevR    = LineIcon(`<path d="m9 18 6-6-6-6"/>`)
	IcChevUD   = LineIcon(`<path d="m7 15 5 5 5-5M7 9l5-5 5 5"/>`)
	IcClock    = LineIcon(`<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.2 2"/>`)
	IcClose    = LineIcon(`<path d="M18 6 6 18M6 6l12 12"/>`)
	IcCode     = LineIcon(`<path d="m8 7-5 5 5 5M16 7l5 5-5 5"/>`)
	IcCopy     = LineIcon(`<rect x="8" y="8" width="13" height="13" rx="2.5"/><path d="M4 16V5.5A2.5 2.5 0 0 1 6.5 3H16"/>`)
	IcEdit     = LineIcon(`<path d="M12 20h9"/><path d="M16.4 3.6a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>`)
	IcExternal = LineIcon(`<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>`)
	IcFile     = LineIcon(`<path d="M14.5 2.5H6.5a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7.5z"/><path d="M14 2.5V8h5.5"/>`)
	IcFilter   = LineIcon(`<path d="M21 4H3l7.2 8.5V19l3.6 1.8v-8.3z"/>`)
	IcFolder   = LineIcon(`<path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9l-.8-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z"/>`)
	IcGlobe    = LineIcon(`<circle cx="12" cy="12" r="9.5"/><path d="M12 2.5a14 14 0 0 0 0 19 14 14 0 0 0 0-19M2.5 12h19"/>`)
	IcGrid     = LineIcon(`<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>`)
	IcImage    = LineIcon(`<rect x="3" y="3" width="18" height="18" rx="2.5"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>`)
	IcInbox    = LineIcon(`<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.5 5.1 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.8 4H7.2a2 2 0 0 0-1.7 1.1z"/>`)
	IcKey      = LineIcon(`<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6M15.5 7.5l3 3L22 7l-3-3"/>`)
	IcLink     = LineIcon(`<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.8 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>`)
	IcLock     = LineIcon(`<rect x="4.5" y="11" width="15" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>`)
	IcMinus    = LineIcon(`<path d="M5 12h14"/>`)
	IcMore     = SolidIcon(`<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>`)
	IcMuted    = LineIcon(`<path d="M11 5 6 9H3v6h3l5 4zM16 9.5l5 5M21 9.5l-5 5"/>`)
	IcNote     = LineIcon(`<path d="M15 2.5H6.5a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7z"/><path d="M14.5 2.5V7h5M8.5 13h7M8.5 17h4.5"/>`)
	IcOpenDir  = LineIcon(`<path d="m6 14 1.5-2.9A2 2 0 0 1 9.2 10H20a2 2 0 0 1 1.9 2.5l-1.5 6a2 2 0 0 1-2 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.7.9l.8 1.2a2 2 0 0 0 1.7.9H18a2 2 0 0 1 2 2v2"/>`)
	IcPlay     = SolidIcon(`<path d="M8 5.5v13l10.5-6.5z"/>`)
	IcPlug     = LineIcon(`<path d="M12 22v-5M9 8V2M15 8V2M18 8v5a6 6 0 0 1-12 0V8z"/>`)
	IcPlus     = LineIcon(`<path d="M12 5v14M5 12h14"/>`)
	IcPulse    = LineIcon(`<path d="M2.5 12.5H7l3-8 4.5 15 3-7h4"/>`)
	IcReload   = LineIcon(`<path d="M21 12a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/>`)
	IcRetry    = LineIcon(`<path d="M3 12a9 9 0 0 1 15-6.7L21 8"/><path d="M21 3v5h-5M21 12a9 9 0 0 1-15 6.7L3 16"/><path d="M8 16H3v5"/>`)
	IcSearch   = LineIcon(`<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>`)
	IcSettings = LineIcon(`<path d="M12.2 2h-.4a2 2 0 0 0-2 2v.2a2 2 0 0 1-1 1.7l-.4.3a2 2 0 0 1-2 0l-.2-.1a2 2 0 0 0-2.7.7l-.2.4a2 2 0 0 0 .7 2.7l.2.1a2 2 0 0 1 1 1.7v.5a2 2 0 0 1-1 1.8l-.2.1a2 2 0 0 0-.7 2.7l.2.4a2 2 0 0 0 2.7.7l.2-.1a2 2 0 0 1 2 0l.4.3a2 2 0 0 1 1 1.7v.2a2 2 0 0 0 2 2h.4a2 2 0 0 0 2-2v-.2a2 2 0 0 1 1-1.7l.4-.3a2 2 0 0 1 2 0l.2.1a2 2 0 0 0 2.7-.7l.2-.4a2 2 0 0 0-.7-2.7l-.2-.1a2 2 0 0 1-1-1.8v-.5a2 2 0 0 1 1-1.7l.2-.1a2 2 0 0 0 .7-2.7l-.2-.4a2 2 0 0 0-2.7-.7l-.2.1a2 2 0 0 1-2 0l-.4-.3a2 2 0 0 1-1-1.7V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>`)
	IcSidebar  = LineIcon(`<rect x="3" y="3.5" width="18" height="17" rx="2.5"/><path d="M9 3.5v17"/>`)
	IcTag      = LineIcon(`<path d="M12.6 2.6A2 2 0 0 0 11.2 2H4a2 2 0 0 0-2 2v7.2a2 2 0 0 0 .6 1.4l8.7 8.7a2.4 2.4 0 0 0 3.4 0l6.6-6.6a2.4 2.4 0 0 0 0-3.4z"/><circle cx="7.5" cy="7.5" r="1.5"/>`)
	IcTrash    = LineIcon(`<path d="M3 6h18M8 6V4h8v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>`)
	IcUndo     = LineIcon(`<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>`)
	IcVolume   = LineIcon(`<path d="M11 5 6 9H3v6h3l5 4zM15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/>`)
)
