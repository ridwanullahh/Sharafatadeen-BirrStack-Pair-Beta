/**
 * Shared seed data - admin users, platform settings.
 * Sharafatadeen is a single-platform (school) project.
 */
import bcrypt from 'bcryptjs';

const ADMIN_PASSWORD = process.env.ADMIN_SEED_PASSWORD || 'ChangeMe@2026';
const passwordHash = bcrypt.hashSync(ADMIN_PASSWORD, 10);

export const sharedSeedData = {
  platform_admins: [
    {
      email: 'admin@sharafatadeen.com',
      passwordHash,
      name: 'Super Admin',
      role: 'super_admin',
      platforms: ['school'],
      avatarUrl: '',
      phone: '+2348000000000',
      lastLoginAt: null,
      active: true,
      metadata: { title: 'System Administrator' },
    },
    {
      email: 'school.admin@sharafatadeen.com',
      passwordHash,
      name: 'Ustadh Abdurrahman Adeyemi',
      role: 'platform_admin',
      platforms: ['school'],
      phone: '+2348000000001',
      active: true,
      metadata: { title: 'School Principal' },
    },
    {
      email: 'principal@sharafatadeen.com',
      passwordHash,
      name: 'Ustadh Yusuf Aliyu',
      role: 'platform_admin',
      platforms: ['school'],
      phone: '+2348000000002',
      active: true,
      metadata: { title: 'Vice Principal' },
    },
  ],

  platform_settings: [
    {
      platform: 'global',
      siteName: 'Sharafatadeen',
      tagline: 'Excellence in Education',
      description: 'Sharafatadeen Group of School - nurturing minds with knowledge and faith.',
      logoUrl: 'https://sharafatadeen.com/favicon.svg',
      primaryColor: '#1E40AF',
      accentColor: '#F97316',
      contactEmail: 'info@sharafatadeen.com',
      contactPhone: '+2348000000000',
      address: 'Sharafatadeen Complex, Lagos, Nigeria',
      location: { type: 'Point', coordinates: [3.3792, 6.5244] },
      socialLinks: {
        twitter: 'https://twitter.com/sharafatadeen',
        facebook: 'https://facebook.com/sharafatadeen',
        instagram: 'https://instagram.com/sharafatadeen',
        youtube: 'https://youtube.com/@sharafatadeen',
      },
      paymentConfig: { provider: 'paystack', currency: 'NGN' },
      metadata: { established: '2020' },
    },
    {
      platform: 'school',
      siteName: 'Sharafatadeen Group of School',
      tagline: 'Excellence in Education',
      description: 'Nurturing minds with knowledge and faith - combining academic excellence with Islamic values.',
      contactEmail: 'school@sharafatadeen.com',
      contactPhone: '+2348000000001',
      address: 'Sharafatadeen School Campus, Lagos',
      socialLinks: {},
      paymentConfig: { provider: 'paystack', currency: 'NGN' },
      metadata: { established: '2021', levels: ['Primary', 'Junior Secondary', 'Senior Secondary'] },
    },
  ],

  contact_submissions: [
    {
      platform: 'school',
      name: 'Fatima Bello',
      email: 'fatima.bello@example.com',
      phone: '+2348031234567',
      subject: 'Admission Inquiry for my son',
      message: 'I would like to inquire about admission for my 7-year-old son into primary 2. What are the requirements?',
      status: 'new',
      department: 'admissions',
      createdAt: new Date(Date.now() - 86400000).toISOString(),
    },
    {
      platform: 'school',
      name: 'Ahmed Tanko',
      email: 'ahmed.tanko@example.com',
      phone: '+2348057654321',
      subject: 'School calendar request',
      message: 'Could you please share the academic calendar for this term?',
      status: 'new',
      department: 'general',
      createdAt: new Date(Date.now() - 43200000).toISOString(),
    },
    {
      platform: 'school',
      name: 'Khadijah Mohammed',
      email: 'khadijah.m@example.com',
      phone: '+2348079876543',
      subject: 'Library membership',
      message: 'How can my children become members of the school library?',
      status: 'new',
      department: 'library',
      createdAt: new Date(Date.now() - 21600000).toISOString(),
    },
    {
      platform: 'school',
      name: 'Ibrahim Aliyu',
      email: 'ibrahim.aliyu@example.com',
      phone: '+2348091234567',
      subject: 'Fees payment plan',
      message: 'I would like to discuss a flexible payment plan for the term fees.',
      status: 'new',
      department: 'finance',
      createdAt: new Date(Date.now() - 10800000).toISOString(),
    },
  ],
};
