/**
 * Single authoritative source of truth for DeliverPin brand identity and asset paths.
 * All image assets under /public/assets/branding/ are derived directly from the
 * official supplied master asset (deliverpin_icon_62d5849d.png, 1024x1024 PNG)
 * without altering geometry, proportions, line thickness, composition, or colours.
 */
export const BRAND = {
  name: 'DeliverPin',
  slogan: 'Find. Pin. Deliver.',
  colors: {
    navy: '#0A1C3F',
    orange: '#FF6B00',
    white: '#FFFFFF',
  },
  assets: {
    /** Exact unmodified 1024x1024 official DeliverPin logo */
    iconMaster: '/assets/branding/deliverpin_icon.png',
    icon512: '/assets/branding/deliverpin_icon_512.png',
    icon192: '/assets/branding/deliverpin_icon_192.png',
    iconMaskable512: '/assets/branding/deliverpin_icon_maskable_512.png',
    iconMaskable192: '/assets/branding/deliverpin_icon_maskable_192.png',
    appleTouchIcon: '/assets/branding/apple-touch-icon.png',
    favicon32: '/assets/branding/favicon-32x32.png',
    favicon16: '/assets/branding/favicon-16x16.png',
  },
} as const;
