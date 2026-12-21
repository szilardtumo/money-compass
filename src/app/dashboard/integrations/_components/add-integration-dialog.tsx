import { apiQueries } from '@/server/api/queries';

import { AddIntegrationMenu } from './add-integration-menu';

export async function AddIntegrationDialog() {
  const institutions = await apiQueries.integrations.getInstitutions();

  return (
    <AddIntegrationMenu
      institutions={institutions
        .map(({ name, country }) => ({ name, country }))
        .toSorted((a, b) => a.name.localeCompare(b.name) || a.country.localeCompare(b.country))}
    />
  );
}
