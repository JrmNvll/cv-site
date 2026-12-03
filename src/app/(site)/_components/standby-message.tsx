/**
 * Tout ce que le site montre quand le CV est en pause : une phrase. Ni nom, ni
 * lien, ni barre, ni pied de page (décision de Jérémie, 2026-12-03).
 */
import {getTranslations} from 'next-intl/server';

export async function StandbyMessage() {
  const t = await getTranslations('standby');

  return (
    // `data-standby` : la marque que le test de fumée cherche — la phrase, elle,
    // voyage aussi avec le catalogue dans un document en ligne.
    <main data-standby className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center px-6 py-16">
      <h1 className="font-serif text-[clamp(1.5rem,4vw,2.25rem)] leading-tight font-normal">{t('message')}</h1>
    </main>
  );
}
