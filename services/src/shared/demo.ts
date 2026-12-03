/**
 * FAKE demo identities seeded on first start, shared by the seed script, the portal sign-in
 * hints and the test suite. They exist only in this demo; the password is intentionally public.
 */
export const DEMO_PASSWORD = 'demo1234';

export interface DemoBrand {
  id: string;
  name: string;
  slug: string;
  apiKey: string;
  accounts: string[];
  crmUsers: { id: string; name: string; email: string; role: 'ADMIN' | 'AGENT' }[];
  customers: { id: string; name: string; email: string; country: string; kycStatus: 'PENDING' | 'VERIFIED' }[];
}

export const DEMO_BRANDS: DemoBrand[] = [
  {
    id: 'brd_acme',
    name: 'Acme Trading',
    slug: 'acme-trading',
    apiKey: 'pk_test_demo_acme_trading_0001',
    accounts: ['psa_alphapay_main', 'psa_betapay_main', 'psa_cryptopay_main'],
    crmUsers: [
      { id: 'usr_acme_admin', name: 'Asha Admin', email: 'admin@acme-trading.test', role: 'ADMIN' },
      { id: 'usr_acme_agent', name: 'Arun Agent', email: 'agent@acme-trading.test', role: 'AGENT' },
    ],
    customers: [
      { id: 'cus_acme_alex', name: 'Alex Morgan', email: 'alex@example.test', country: 'GB', kycStatus: 'VERIFIED' },
      { id: 'cus_acme_priya', name: 'Priya Nair', email: 'priya@example.test', country: 'IN', kycStatus: 'PENDING' },
      { id: 'cus_acme_sam', name: 'Sam Lee', email: 'sam@example.test', country: 'SG', kycStatus: 'VERIFIED' },
    ],
  },
  {
    id: 'brd_nova',
    name: 'Nova Games',
    slug: 'nova-games',
    apiKey: 'pk_test_demo_nova_games_0002',
    accounts: ['psa_alphapay_main', 'psa_cryptopay_main'],
    crmUsers: [{ id: 'usr_nova_admin', name: 'Nina Admin', email: 'admin@nova-games.test', role: 'ADMIN' }],
    customers: [
      { id: 'cus_nova_jiwoo', name: 'Ji-woo Park', email: 'jiwoo@example.test', country: 'KR', kycStatus: 'VERIFIED' },
      { id: 'cus_nova_mateo', name: 'Mateo Rossi', email: 'mateo@example.test', country: 'IT', kycStatus: 'PENDING' },
    ],
  },
];
