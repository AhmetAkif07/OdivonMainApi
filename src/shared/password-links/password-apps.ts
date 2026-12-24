import { PRODUCT_MODULES, ProductModule } from '../authorization/constants';
import { MODULE_WELCOME_CONTENT } from '../mail/welcome-templates';

/** Live address of each product's web app and its sign-in path; `APP_URL_<PRODUCT>` overrides the address. */
const PRODUCT_APPS: Record<ProductModule, { url: string | null; login: string }> = {
  vet: { url: 'https://vet.odivon.com', login: '/login' },
  farm: { url: 'https://farm.odivon.com', login: '/auth/login' },
  gym: { url: 'https://gym.odivon.com', login: '/auth/login' },
  spa: { url: 'https://spa.odivon.com', login: '/auth/login' },
  hair: { url: 'https://hair.odivon.com', login: '/auth/login' },
  beauty: { url: 'https://beauty.odivon.com', login: '/login' },
  apm: { url: 'https://apm.odivon.com', login: '/login' },
  rentacar: { url: 'https://rent.odivon.com', login: '/auth/login' },
  drivingschool: { url: 'https://driving.odivon.com', login: '/auth/login' },
  parking: { url: 'https://park.odivon.com', login: '/login' },
  fgas: { url: 'https://fgas.odivon.com', login: '/login' },
  'machine-ce': { url: 'https://machinece.odivon.com', login: '/login' },
  'food-label': { url: 'https://foodlabel.odivon.com', login: '/login' },
  'product-safe': { url: 'https://productsafe.odivon.com', login: '/login' },
  'fire-safe': { url: 'https://firesafe.odivon.com', login: '/login' },
  'pay-fair': { url: 'https://payfair.odivon.com', login: '/login' },
  'cargo-docs': { url: 'https://cargodocs.odivon.com', login: '/login' },
  kids: { url: 'https://kids.odivon.com', login: '/login' },
  'cyber-ready': { url: null, login: '/login' },
  diet: { url: 'https://diet.odivon.com', login: '/login' },
};

export function productBrand(product: ProductModule): string {
  return product === 'gym' ? 'OdivonGYM' : MODULE_WELCOME_CONTENT[product].brand;
}

function productAppUrl(product: ProductModule): string | null {
  const configured = process.env[`APP_URL_${product.toUpperCase().replace(/-/g, '_')}`]?.trim();
  return (configured || PRODUCT_APPS[product].url)?.replace(/\/+$/, '') ?? null;
}

/** Sign-in page of the product; OdivonDiet clients sign in to their own portal. */
export function productLoginUrl(product: ProductModule, dietMember = false): string | null {
  const url = productAppUrl(product);
  if (!url) return null;
  return `${url}${product === 'diet' && dietMember ? '/portal/login' : PRODUCT_APPS[product].login}`;
}

/** Products whose released web app has the `/sifre-belirle` page (`PASSWORD_PAGE_PRODUCTS`, comma separated). */
function productsWithPasswordPage(): Set<ProductModule> {
  const listed = (process.env.PASSWORD_PAGE_PRODUCTS ?? '').split(',').map((product) => product.trim());
  return new Set(PRODUCT_MODULES.filter((product) => listed.includes(product)));
}

/** Address in the e-mail: the product's own page once it is live, until then the shared page of this API. */
export function passwordPageUrl(product: ProductModule, token: string): string {
  const query = `?kod=${encodeURIComponent(token)}`;
  const appUrl = productAppUrl(product);
  if (appUrl && productsWithPasswordPage().has(product)) return `${appUrl}/sifre-belirle${query}`;
  const apiUrl = process.env.PUBLIC_API_URL?.trim() || 'https://mainapi.odivon.com';
  return `${apiUrl.replace(/\/+$/, '')}/api/v1/identity/password${query}`;
}
