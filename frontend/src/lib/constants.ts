/**
 * App-wide constants for Sharafatadeen Platform
 *
 * Brand palette: Deep Green (#15803D) + Golden Yellow (#EAB308) on warm cream.
 * Distinct from Minhaajulhudaa (#05B34D / #F2B91C).
 */

export const PLATFORMS = {
  school: {
    name: 'Sharafatadeen Group of School',
    slug: 'school',
    path: '/school',
    tagline: 'Excellence in Education',
    description: 'Nurturing minds with knowledge and faith',
    accent: 'yellow',
  },
} as const;

export type PlatformSlug = keyof typeof PLATFORMS;

export const BRAND = {
  name: 'Sharafatadeen',
  fullName: 'Sharafatadeen Group of School',
  tagline: 'Excellence in Education',
  colors: {
    primary: '#15803D',     // Deep green (distinct from Minhaajulhudaa #05B34D)
    accent: '#EAB308',      // Golden yellow (distinct from Minhaajulhudaa #F2B91C)
    dark: '#1A2E1A',        // Dark green-tinted
    bg: '#FEFCE8',          // Warm cream
    surface: '#F7FEE7',
    white: '#FFFFFF',
  },
  contact: {
    phone: '+234 805 123 4567',
    phoneDisplay: '+234 805 123 4567',
    email: 'info@sharafatadeen.sch.ng',
    address: 'KM 4, Lagos-Ibadan Expressway, Lagos, Nigeria',
  },
} as const;

export const NAV_ITEMS = {
  school: [
    { label: 'Home', href: '/school' },
    { label: 'About', href: '/school/about' },
    { label: 'Programs', href: '/school/programs' },
    { label: 'Admission', href: '/school/admission' },
    { label: 'Classes', href: '/school/classes' },
    { label: 'Calendar', href: '/school/calendar' },
    { label: 'News', href: '/school/news' },
    { label: 'Shop', href: '/school/shop' },
    { label: 'Library', href: '/school/library' },
    { label: 'Courses', href: '/school/courses' },
    { label: 'Contact', href: '/school/contact' },
  ],
} as const;

export const ADMIN_ROLES = {
  SUPER_ADMIN: 'super_admin',
  PLATFORM_ADMIN: 'platform_admin',
  EDITOR: 'editor',
  AUTHOR: 'author',
} as const;

export const DONATION_CATEGORIES = [
  'zakaat',
  'sadaqah',
  'waqf',
  'construction',
  'operational',
  'emergency',
  'orphans',
  'water',
  'food',
  'education',
] as const;

export const PAYMENT_METHODS = [
  'card',
  'bank_transfer',
  'cash',
  'mobile_money',
  'ussd',
] as const;

export const STATUS_COLORS: Record<string, string> = {
  active: 'badge-primary',
  pending: 'badge-accent',
  completed: 'badge-primary',
  cancelled: '',
  rejected: '',
  approved: 'badge-primary',
};
