/**
 * `POST /admin/api/pause` — mettre le CV en pause, ou le remettre en ligne.
 *
 * Le champ `etat` dit l'état **voulu**, pas « bascule » : un formulaire périmé
 * ou renvoyé deux fois ne rouvre pas un site qu'on croyait fermé. Demander
 * l'état déjà en place n'écrit rien et vaut succès.
 *
 * `@/journal` est importé **à l'appel** (voir `visiteurs/[id]/route.ts`).
 */
import type {NextRequest} from 'next/server';
import {mutationRoute} from '../../_lib/mutation-route';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest): Promise<Response> {
  const {setSitePaused} = await import('@/journal');
  return mutationRoute(request, {
    fields: [{name: 'etat', max: 16}],
    apply: async ({etat}) => {
      if (etat !== 'pause' && etat !== 'en-ligne') return 'invalid';
      setSitePaused(etat === 'pause');
      return 'ok';
    }
  });
}
