'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { actionClient, authenticatedActionClient } from '@/lib/api';
import { createWritableServerSupabaseClient } from '@/lib/supabase/server';
import { schema } from '@/server/db';

export const updateProfile = authenticatedActionClient
  .inputSchema(
    z.object({
      mainCurrency: z.string().length(3).toLowerCase(),
    }),
  )
  .action(async ({ parsedInput, ctx }) => {
    await ctx.db.rls(async (tx) => {
      await tx
        .insert(schema.profiles)
        .values({
          id: ctx.userId,
          mainCurrency: parsedInput.mainCurrency,
        })
        .onConflictDoUpdate({
          target: schema.profiles.id,
          set: { mainCurrency: parsedInput.mainCurrency },
        });
    });

    revalidatePath('/dashboard', 'layout');
  });

export const signOut = actionClient.action(async () => {
  const supabase = await createWritableServerSupabaseClient();
  const { error } = await supabase.auth.signOut();
  if (error) {
    throw error;
  }
  redirect('/auth/login');
});
