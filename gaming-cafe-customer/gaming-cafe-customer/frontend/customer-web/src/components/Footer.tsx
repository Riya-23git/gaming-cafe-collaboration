import type { PublicSiteBootstrap } from '@gcs/types';
import { useT } from '../lib/i18n.js';
import { contactOf } from '../lib/site.js';
import { telLink, whatsappLink } from '../lib/format.js';
import type { SocialContent } from '../lib/types.js';
import { navItems } from './Header.js';
import { IconLocationPin } from './gog/icons.js';

const POLICY_KEYS = [
  ['policies.privacy', 'privacy', 'Privacy policy'],
  ['policies.terms', 'terms', 'Terms of use'],
  ['policies.refund', 'refund', 'Cancellation & refunds'],
] as const;

const SOCIAL: Array<[keyof SocialContent, string]> = [
  ['instagram', 'Instagram'],
  ['youtube', 'YouTube'],
  ['facebook', 'Facebook'],
  ['discord', 'Discord'],
  ['x', 'X'],
];

/** Pretty Indian number: +917448628134 -> "+91 74486 28134". */
const prettyPhone = (p: string) => (/^\+91\d{10}$/.test(p) ? `+91 ${p.slice(3, 8)} ${p.slice(8)}` : p);

/**
 * Centred footer: the cafe's logo big in the middle (name as text when there is no logo), nav links, contact
 * buttons, address and socials in a row, then the copyright line and policies.
 */
export function Footer({ site }: { site: PublicSiteBootstrap }) {
  const t = useT();
  const about = (site.content.footer as { about?: string } | undefined)?.about;
  const social = (site.content.social ?? {}) as SocialContent;
  const contact = contactOf(site);
  const wa = whatsappLink(contact.whatsapp, `Hi ${site.tenant.name}!`);
  const tel = telLink(contact.phone);
  const policies = POLICY_KEYS.filter(([k]) => site.content[k]);
  const socials = SOCIAL.filter(([k]) => social[k]);
  const logo = site.branding?.logoUrl;

  return (
    <footer className="ft">
      {/* Menu: one row across the full width, above the three columns. */}
      <nav aria-label="Footer" className="ft-navrow">
        <ul className="ft-nav">
          {navItems(site).map((i) => (
            <li key={i.href}><a href={i.href}>{t(i.key)}</a></li>
          ))}
        </ul>
      </nav>
      {/* Three columns: contact (left), logo + copyright (centre), address (right). */}
      <div className="ft-inner ft-cols">
        <div className="ft-left">
          {(tel || wa || contact.email) && (
            <ul className="ft-contact">
              {wa && <li><a className="ft-btn ft-btn-wa" href={wa} target="_blank" rel="noopener">{t('whatsapp')}</a></li>}
              {tel && <li><a className="ft-btn" href={tel}>{t('call')} {contact.phone ? prettyPhone(contact.phone) : ''}</a></li>}
              {contact.email && <li><a className="ft-btn" href={`mailto:${contact.email}`}>{contact.email}</a></li>}
            </ul>
          )}
        </div>

        <div className="ft-center">
          <a href="/" className="ft-logo" aria-label={`${site.tenant.name} home`}>
            {logo ? <img src={logo} alt={site.tenant.name} width={320} height={200} /> : <span className="ft-name">{site.tenant.name}</span>}
          </a>
          {about && <p className="ft-about">{about}</p>}
          <p className="ft-copy">{t('ft_rights', { y: new Date().getFullYear(), name: site.tenant.name })}</p>
        </div>

        <div className="ft-right">
          {/* Map pin with the address beside it; the whole block opens the Contact page (address, live map, directions). */}
          <a href="/contact" className="ft-map" title="Find us on the map">
            <span className="ft-map-ic"><IconLocationPin id="ft-pin" /></span>
            <span className="ft-map-text">
              <span className="ft-map-label">Find us</span>
              {site.branches.map((b) => (
                <address key={b.id} className="ft-addr">
                  <span>{b.name}</span>
                  {b.addressLine1}, {b.city}
                </address>
              ))}
            </span>
          </a>
          {socials.length > 0 && (
            <ul className="ft-social" aria-label={t('footer_follow')}>
              {socials.map(([k, label]) => (
                <li key={k}><a href={social[k]!} target="_blank" rel="noopener me">{label}</a></li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="ft-bottom">
        {policies.length > 0 && (
          <ul className="ft-policies" aria-label={t('footer_policies')}>
            {policies.map(([, slug, label]) => (
              <li key={slug}><a href={`/policies/${slug}`}>{(site.content[`policies.${slug}`] as { title?: string }).title ?? label}</a></li>
            ))}
          </ul>
        )}
      </div>
    </footer>
  );
}
