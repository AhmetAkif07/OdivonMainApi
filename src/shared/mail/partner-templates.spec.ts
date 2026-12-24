import { buildPartnerEmail } from './partner-templates';

describe('buildPartnerEmail', () => {
  it('writes the button address out and numbers the next steps', () => {
    const { brand, html } = buildPartnerEmail({
      subject: 'Onaylandı',
      heading: 'Hoş geldiniz',
      body: ['Merhaba Ayşe,'],
      rows: [['Kod', 'PK7M2QXA'], ['Boş', '']],
      cta: { url: 'https://partner.odivon.com/sifre-belirle?kod=abc', label: 'Şifremi belirle' },
      steps: ['Bir', 'İki'],
    });
    expect(brand).toBe('Odivon Satış Ortaklığı');
    expect(html.match(/href="https:\/\/partner\.odivon\.com\/sifre-belirle\?kod=abc"/g)).toHaveLength(2);
    expect(html).toContain('PK7M2QXA');
    expect(html).not.toContain('Boş');
    expect(html).toContain('>2.</td>');
  });

  it('escapes values, drops unsafe links and keeps the subject on one line', () => {
    const { subject, html } = buildPartnerEmail({
      subject: 'Konu\r\nBcc: x@y.z',
      heading: '<script>alert(1)</script>',
      body: ['<img src=x>'],
      cta: { url: 'javascript:alert(1)', label: 'Tıkla' },
    });
    expect(subject).not.toMatch(/[\r\n]/);
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('javascript:');
  });
});
