/**
 * Le titre de l'onglet en pause : celui du site porte le nom, il ne sert donc
 * pas ici. `absolute` pour qu'aucun gabarit parent ne l'y ajoute.
 */
import type {Metadata} from 'next';
import {hasLocale} from 'next-intl';
import {getTranslations} from 'next-intl/server';
import {routing} from '@/i18n/routing';

export async function standbyMetadata(locale: string): Promise<Metadata> {
  const t = await getTranslations({
    locale: hasLocale(routing.locales, locale) ? locale : routing.defaultLocale,
    namespace: 'standby'
  });
  return {title: {absolute: t('title')}, robots: {index: false, follow: false}};
}
