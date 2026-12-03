/**
 * Coquille bilingue — tout ce qui vit sous un préfixe de langue.
 * `<html>` et `<body>` viennent de la racine du site, `src/app/(site)/layout.tsx` ;
 * `/admin` vit dans une autre racine, hors `[locale]` (AD-10).
 */
import type {Metadata} from 'next';
import type {ReactNode} from 'react';
import {NextIntlClientProvider, hasLocale} from 'next-intl';
import {getTranslations, setRequestLocale} from 'next-intl/server';
import {notFound} from 'next/navigation';
import {sitePaused} from '@/app/_lib/visit';
import {routing} from '@/i18n/routing';
import {standbyMetadata} from '../_components/standby-metadata';

type LocaleParams = {locale: string};

export function generateStaticParams(): LocaleParams[] {
  return routing.locales.map((locale) => ({locale}));
}


export async function generateMetadata({
  params
}: {
  params: Promise<LocaleParams>;
}): Promise<Metadata> {
  const {locale} = await params;
  if (await sitePaused()) return standbyMetadata(locale);
  const t = await getTranslations({
    locale: hasLocale(routing.locales, locale) ? locale : routing.defaultLocale,
    namespace: 'meta'
  });

  return {
    // La page CV garde le titre du site — « CV — Jérémie Nouvelle », décision
    // du 2026-09-22 ; une page secondaire (story 9) y ajoute le sien devant :
    // « Mentions légales & confidentialité — CV — Jérémie Nouvelle ».
    title: {default: t('title'), template: `%s — ${t('title')}`},
    description: t('description'),
    // AD-11 : la balise est répétée par l'application, en plus de l'en-tête
    // `X-Robots-Tag` posé par Caddy. Redondance voulue.
    robots: {index: false, follow: false}
  };
}

export default async function LocaleLayout({
  children,
  params
}: {
  children: ReactNode;
  params: Promise<LocaleParams>;
}) {
  const {locale} = await params;
  if (!hasLocale(routing.locales, locale)) {
    notFound();
  }
  setRequestLocale(locale);

  // En pause, aucun composant client : le fournisseur enverrait tout le
  // catalogue de messages au navigateur pour une phrase.
  if (await sitePaused()) return children;

  return <NextIntlClientProvider>{children}</NextIntlClientProvider>;
}
