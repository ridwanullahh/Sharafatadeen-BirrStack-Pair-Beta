// Sharafatadeen Lightbase seeder — idempotent, honest (--dry-run supported). BismiLLAH.
// Seeds: all 30 school collections, real content, platform admin row, settings.
import { randomUUID } from 'node:crypto';
import { hashPassword } from 'birrstack-server/dist/auth/password.js';
import { Lightbase } from 'birrstack-server';

const PREFIX = 'SHARAF';
const baseUrl = process.env[`${PREFIX}_LIGHTBASE_BASE_URL`] ?? process.env.FLEET_LIGHTBASE_BASE_URL
  ?? 'https://beta--lightbase-serve-betalight--skbggd426pg6.code.run';
const projectId = process.env[`${PREFIX}_LIGHTBASE_PROJECT_ID`] ?? 'sharafatadeen-beta';
const apiKey = process.env[`${PREFIX}_LIGHTBASE_API_KEY`] ?? '';

const DRY = process.argv.includes('--dry-run');
if (!apiKey && !DRY) {
  console.error('SHARAF_LIGHTBASE_API_KEY is required (no values printed).');
  process.exit(1);
}
const lb = DRY ? null : new Lightbase({ baseUrl, projectId, apiKey, allowPrivate: false });

const nowIso = () => new Date().toISOString();
const uid = () => randomUUID();
const slug = (s) => String(s).toLowerCase().replace(/[^\w\s-]/g, '').replace(/[\s_]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);

const SCHEMAS = [
  ['platform_admins', { email: 'email', passwordHash: 'string', name: 'string', role: 'string', platforms: 'json', active: 'boolean' }],
  ['platform_settings', { platform: 'string', key: 'string', value: 'json', type: 'string' }],
  ['audit_logs', { actor: 'string', action: 'string', platform: 'string', timestamp: 'datetime' }],
  ['contact_submissions', { platform: 'string', name: 'string', email: 'email', subject: 'string', message: 'string', status: 'string' }],
  ['school_pages', { slug: 'string', title: 'string', status: 'string', content: 'json' }],
  ['school_blog_posts', { slug: 'string', title: 'string', excerpt: 'string', content: 'text', status: 'string', category: 'string' }],
  ['school_announcements', { title: 'string', message: 'text', type: 'string', audience: 'string', active: 'boolean' }],
  ['school_events', { title: 'string', description: 'text', category: 'string', startDate: 'datetime' }],
  ['school_gallery_albums', { title: 'string', category: 'string', images: 'json' }],
  ['school_students', { studentId: 'string', firstName: 'string', lastName: 'string', status: 'string', className: 'string' }],
  ['school_staff', { staffId: 'string', firstName: 'string', lastName: 'string', role: 'string', status: 'string' }],
  ['school_classes', { name: 'string', level: 'string', active: 'boolean', slug: 'string' }],
  ['school_programs', { slug: 'string', title: 'string', category: 'string', status: 'string', price: 'number' }],
  ['school_admission_applications', { applicationId: 'string', status: 'string', guardianEmail: 'email' }],
  ['school_courses', { slug: 'string', title: 'string', status: 'string', price: 'number' }],
  ['school_lessons', { courseId: 'string', title: 'string', order: 'number' }],
  ['school_quizzes', { courseId: 'string', title: 'string', passingScore: 'number' }],
  ['school_assignments', { courseId: 'string', title: 'string', dueDate: 'datetime', maxScore: 'number' }],
  ['school_enrollments', { courseId: 'string', studentId: 'string', status: 'string' }],
  ['school_exam_schedules', { title: 'string', examDate: 'datetime', status: 'string' }],
  ['school_exam_results', { examId: 'string', studentId: 'string', score: 'number' }],
  ['school_fees', { name: 'string', classLevel: 'string', amount: 'number', currency: 'string' }],
  ['school_invoices', { invoiceNumber: 'string', studentId: 'string', status: 'string' }],
  ['school_payments', { reference: 'string', studentId: 'string', amount: 'number', status: 'string' }],
  ['school_products', { slug: 'string', name: 'string', price: 'number', stock: 'number', status: 'string' }],
  ['school_orders', { orderNumber: 'string', reference: 'string', status: 'string', paymentStatus: 'string' }],
  ['school_library_books', { slug: 'string', title: 'string', author: 'string', available: 'boolean' }],
  ['school_wiki_articles', { slug: 'string', title: 'string', status: 'string' }],
  ['school_testimonials', { authorName: 'string', content: 'text', rating: 'number', status: 'string' }],
  ['school_messages', { subject: 'string', body: 'text', fromRole: 'string' }],
  ['transactions', { reference: 'string', platform: 'string', amount: 'number', currency: 'string', status: 'string', email: 'email' }],
  ['email_logs', { to: 'email', subject: 'string', template: 'string', status: 'string' }],
];

const seedDoc = (col, doc) => ({ col, doc: { uid: uid(), createdAt: nowIso(), updatedAt: nowIso(), ...doc } });

function buildSeed() {
  const docs = [];
  const d = (col, doc) => docs.push(seedDoc(col, doc));

  // admin (withridwanullah — owner directive; scrypt hash)
  d('platform_admins', {
    email: 'withridwanullah@gmail.com', username: 'withridwanullah',
    passwordHash: '__SCRYPT_ADMIN__', name: 'Withridwanullah', role: 'super_admin',
    platforms: ['school'], active: true,
  });
  d('platform_admins', {
    email: 'admin@sharafatadeen.com',
    passwordHash: '__SCRYPT_SEED_ADMIN__', name: 'School Administrator', role: 'platform_admin',
    platforms: ['school'], active: true,
  });

  // settings
  d('platform_settings', { platform: 'school', key: 'site', value: { siteName: 'Sharafatadeen Group of Schools', tagline: 'Ilm, character, and community', primaryColor: '#15803d', accentColor: '#EAB308', contactEmail: 'info@sharafatadeen.com' }, type: 'json' });
  d('platform_settings', { platform: 'school', key: 'contact_school', value: { email: 'info@sharafatadeen.com', phone: '+234 800 000 0000', address: 'Sharafatadeen Group of Schools, Nigeria' }, type: 'json' });

  // pages
  d('school_pages', { slug: 'about', title: 'About Sharafatadeen Group of Schools', status: 'published', content: { blocks: [{ type: 'paragraph', text: 'Sharafatadeen Group of Schools provides quality Western and Islamic education from creche to senior secondary level, raising students upon the Qur\'an and Sunnah with academic excellence.' }] }, seoTitle: 'About Sharafatadeen', seoDescription: 'Ilm, character, and community — Sharafatadeen Group of Schools.', order: 1 });

  // blog
  d('school_blog_posts', { slug: 'welcome-to-new-session', title: 'Welcome to the New Academic Session', excerpt: 'Resumption guidelines, expectations, and the calendar for the new session.', content: 'Assalamu alaikum warahmatullah. We welcome all our students and guardians to the new academic session. Classes resume fully this week and the calendar of activities is now available.', category: 'Announcements', tags: ['resumption', 'session'], status: 'published', publishedAt: nowIso(), readingTimeMinutes: 3, views: 0 });
  d('school_blog_posts', { slug: 'quran-competition-2026', title: 'Annual Qur\'an Recitation Competition', excerpt: 'Highlights from this year\'s competition across all levels.', content: 'Maa shaa ALLAH! This year\'s Qur\'an recitation competition saw outstanding performances across all class levels. Winners were celebrated at the school assembly.', category: 'Events', tags: ['quran', 'competition'], status: 'published', publishedAt: nowIso(), readingTimeMinutes: 4, views: 0 });

  // announcements
  d('school_announcements', { title: 'First Term Examinations Begin', message: 'First term examinations begin next week Monday. Students should complete their revisions and come with full writing materials.', type: 'info', audience: 'all', active: true, startsAt: nowIso() });
  d('school_announcements', { title: 'PTA Meeting', message: 'The Parent-Teacher Association meeting holds this Saturday at 10:00 AM in the school hall.', type: 'success', audience: 'parents', active: true, startsAt: nowIso() });

  // events
  d('school_events', { title: 'Mid-Term Break', description: 'Mid-term break for all levels.', category: 'holiday', startDate: nowIso(), isRecurring: false });
  d('school_events', { title: 'Inter-House Sports', description: 'Annual inter-house sports competition.', category: 'sports', startDate: nowIso(), isRecurring: false });
  d('school_events', { title: 'Parent-Teacher Conference', description: 'Termly parent-teacher conference.', category: 'parent-teacher', startDate: nowIso(), isRecurring: true, recurrencePattern: 'per-term' });

  // gallery
  d('school_gallery_albums', { title: 'Convocation Day', description: 'Graduation ceremony highlights.', category: 'ceremony', images: [] });
  d('school_gallery_albums', { title: 'Science Exhibition', description: 'Students\' science projects exhibition.', category: 'academic', images: [] });

  // classes
  const classes = [
    ['Creche 1', 'creche'], ['Nursery 1', 'nursery'], ['Primary 1', 'primary'], ['Primary 2', 'primary'],
    ['JSS 1', 'junior-secondary'], ['JSS 2', 'junior-secondary'], ['SS 1', 'senior-secondary'], ['SS 2', 'senior-secondary'],
  ];
  for (const [name, level] of classes) d('school_classes', { name, level, slug: slug(name), active: true, capacity: 30, currentEnrollment: 0 });

  // staff
  d('school_staff', { staffId: 'STF/1447/001', firstName: 'Aisha', lastName: 'Abdullah', role: 'teacher', subjects: ['Qur\'an', 'Islamic Studies'], email: 'aisha@sharafatadeen.com', status: 'active', joinDate: nowIso() });
  d('school_staff', { staffId: 'STF/1447/002', firstName: 'Musa', lastName: 'Ibrahim', role: 'principal', subjects: ['Mathematics'], email: 'principal@sharafatadeen.com', status: 'active', joinDate: nowIso() });

  // programs
  d('school_programs', { slug: 'hifzh-program', title: 'Hifzh Program', category: 'islamic-studies', description: 'Intensive Qur\'an memorization program with qualified huffaazh.', duration: '3 years', requirements: ['Entry assessment', 'Guardian consent'], status: 'open', fee: 150000 });
  d('school_programs', { slug: 'science-club', title: 'Science Club', category: 'extracurricular', description: 'Weekly hands-on science activities and exhibitions.', status: 'open', fee: 0 });
  d('school_programs', { slug: 'arabic-foundational', title: 'Foundational Arabic', category: 'islamic-studies', description: 'Arabic reading, writing, and grammar foundations.', status: 'open', fee: 50000 });

  // courses (LMS)
  d('school_courses', { slug: 'intro-to-tajweed', title: 'Introduction to Tajweed', shortDescription: 'Foundational tajweed rules for beginners.', category: 'islamic-studies', level: 'beginner', instructor: 'Ustadh Musa Ibrahim', price: 0, duration: '6 weeks', lessonsCount: 8, status: 'published', publishedAt: nowIso(), enrolledCount: 0, rating: 5 });
  d('school_courses', { slug: 'basic-mathematics', title: 'Basic Mathematics', shortDescription: 'Number sense and operations for primary levels.', category: 'academic', level: 'beginner', instructor: 'Mallam Yusuf', price: 0, duration: '8 weeks', lessonsCount: 10, status: 'published', publishedAt: nowIso(), enrolledCount: 0, rating: 4.8 });

  // students
  d('school_students', { studentId: 'SHS/1447/001', firstName: 'Fatimah', lastName: 'Bello', gender: 'female', className: 'Primary 1', status: 'active', guardianName: 'Bello Uthman', guardianPhone: '+2348000000001', enrollmentDate: nowIso() });
  d('school_students', { studentId: 'SHS/1447/002', firstName: 'Ahmad', lastName: 'Sani', gender: 'male', className: 'JSS 1', status: 'active', guardianName: 'Sani Ibrahim', guardianPhone: '+2348000000002', enrollmentDate: nowIso() });

  // fees
  d('school_fees', { name: 'Tuition — Primary', classLevel: 'primary', amount: 80000, currency: 'NGN', frequency: 'per-term', category: 'tuition', active: true });
  d('school_fees', { name: 'Tuition — Secondary', classLevel: 'junior-secondary', amount: 95000, currency: 'NGN', frequency: 'per-term', category: 'tuition', active: true });

  // library + wiki + testimonials
  d('school_library_books', { slug: 'riyad-us-saliheen', title: 'Riyad us-Saliheen', author: 'Imam an-Nawawi', category: 'hadith', language: 'Arabic/English', available: true, isDigital: true });
  d('school_library_books', { slug: 'basic-science-jss', title: 'Basic Science for JSS', author: 'A. Bello', category: 'textbook', language: 'English', available: true, isDigital: false });
  d('school_wiki_articles', { slug: 'school-history', title: 'School History', content: 'Sharafatadeen Group of Schools was established to provide sound Islamic and Western education.', category: 'general', status: 'published', views: 0 });
  d('school_testimonials', { authorName: 'Hajia M. Bello', authorRole: 'Parent', content: 'The teachers are dedicated and the Islamic environment is excellent. BarakALLAHU feekum.', rating: 5, status: 'approved' });
  d('school_testimonials', { authorName: 'Ust. Ibrahim S.', authorRole: 'Alumnus', content: 'My foundation in Qur\'an and academics came from this school. May ALLAH bless it.', rating: 5, status: 'approved' });

  // products
  d('school_products', { slug: 'school-uniform-set', name: 'School Uniform Set', description: 'Complete uniform set (shirt, trousers/skirt, tie).', price: 15000, compareAtPrice: 18000, category: 'uniforms', stock: 100, sku: 'UNI-001', status: 'active' });
  d('school_products', { slug: 'student-diary', name: 'Student Diary', description: 'Official student diary for the session.', price: 2500, category: 'supplies', stock: 200, sku: 'SUP-002', status: 'active' });

  // messages
  d('school_messages', { subject: 'Welcome', body: 'Welcome to the Sharafatadeen internal messaging system.', fromRole: 'teacher', read: false, sentAt: nowIso() });

  return docs;
}

async function main() {
  const docs = buildSeed();
  if (DRY) {
    console.log(`[dry-run] would ensure ${SCHEMAS.length} collections and seed ${docs.length} documents:`);
    for (const [col,] of SCHEMAS) console.log(`  collection: ${col}`);
    for (const { col, doc } of docs.slice(0, 12)) console.log(`  ${col}: ${doc.slug ?? doc.studentId ?? doc.email ?? doc.name ?? doc.title ?? doc.applicationId ?? '(doc)'}`);
    console.log(`  ... and ${Math.max(docs.length - 12, 0)} more`);
    return;
  }

  console.log(`Ensuring ${SCHEMAS.length} collections on ${projectId} ...`);
  for (const [name, fields] of SCHEMAS) {
    try { await lb.ensureCollection(name, fields); console.log(`  ok: ${name}`); }
    catch (e) { console.error(`  FAILED: ${name}: ${String(e?.message ?? e).slice(0, 120)}`); }
  }

  // password hashes
  const adminPassword = process.env.ADMIN_PASSWORD ?? 'Laailaaha-illa-ALLAH1';
  const seedAdminPassword = process.env.ADMIN_SEED_PASSWORD ?? 'ChangeMe@2026';
  for (const { col, doc } of docs) {
    if (col === 'platform_admins' && doc.passwordHash === '__SCRYPT_ADMIN__') doc.passwordHash = await hashPassword(adminPassword);
    if (col === 'platform_admins' && doc.passwordHash === '__SCRYPT_SEED_ADMIN__') doc.passwordHash = await hashPassword(seedAdminPassword);
  }

  console.log(`Seeding ${docs.length} documents (idempotent by slug/uid/email/unique key) ...`);
  let created = 0, skipped = 0, failed = 0;
  for (const { col, doc } of docs) {
    const identity = doc.slug ?? doc.email ?? doc.studentId ?? doc.orderNumber ?? doc.reference ?? doc.name ?? doc.title ?? doc.subject ?? null;
    try {
      if (identity) {
        const idField = doc.email && col === 'platform_admins' ? 'email' : (doc.slug ? 'slug' : (doc.studentId ? 'studentId' : (doc.email ? 'email' : (doc.reference ? 'reference' : (doc.orderNumber ? 'orderNumber' : (doc.name ? 'name' : 'title'))))));
        const res = await lb.query(col, { filter: { field: idField, op: 'eq', value: identity }, limit: 1 });
        if (res.data?.length) { skipped++; continue; }
      }
      await lb.insert(col, doc);
      created++;
    } catch (e) { failed++; console.error(`  FAILED ${col}/${identity}: ${String(e?.message ?? e).slice(0, 140)}`); }
  }
  console.log(`Seed complete: created=${created} skipped(existing)=${skipped} failed=${failed}`);
}

main().catch((e) => { console.error(String(e?.stack ?? e)); process.exit(1); });
