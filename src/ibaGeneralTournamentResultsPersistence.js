const clean = value => String(value ?? "").trim();
const required = (value,label) => { const v=clean(value); if(!v) throw new Error(`IBA ${label} is required.`); return v; };
export async function persistIbaGeneralTournamentResults({client,event,entries=[],importedAt=new Date().toISOString()}={}) {
 if(!client?.from) throw new Error("A privileged Supabase client is required.");
 const sourceEventId=required(event?.sourceId,"event ID");
 const savedEvent=await client.from("iba_tournament_events").upsert({source_system:"IBA",source_event_id:sourceEventId,event_name:required(event.name,"event name"),event_type:event.eventType||"Other",event_format:event.format||"Other",event_state:event.state||"Complete",starts_on:event.startsOn||null,event_url:event.url||null,source_payload:event.raw||{},last_imported_at:importedAt,updated_at:importedAt},{onConflict:"source_system,source_event_id"}).select("id").single();
 if(savedEvent.error) throw new Error(`Could not save IBA event: ${savedEvent.error.message}`);
 const eventId=savedEvent.data.id;
 const imp=await client.from("iba_tournament_imports").insert({event_id:eventId,import_state:"Started",source_event_state:event.state||"Complete",source_fetched_at:importedAt,imported_at:importedAt,entries_seen:entries.length,source_payload:{importType:"general-event-results",sourceEventId}}).select("id").single();
 if(imp.error) throw new Error(`Could not start IBA import history: ${imp.error.message}`);
 const importId=imp.data.id;
 try {
  const rows=entries.map(entry=>({event_id:eventId,source_entry_id:required(entry.sourceEntryId,"entry ID"),entry_type:entry.entryType||"Other",display_name:required(entry.displayName,"entry name"),placement:entry.placement||null,finish_position:Number.isInteger(entry.finishPosition)?entry.finishPosition:null,wins:Number.isInteger(entry.wins)?entry.wins:null,losses:Number.isInteger(entry.losses)?entry.losses:null,forfeits:Number.isInteger(entry.forfeits)?entry.forfeits:null,prize_amount:entry.prizeAmount?Number(entry.prizeAmount):null,source_payload:entry.sourcePayload||{},updated_at:importedAt}));
  if(rows.length){const saved=await client.from("iba_tournament_entries").upsert(rows,{onConflict:"event_id,source_entry_id"}).select("id,source_entry_id"); if(saved.error) throw new Error(`Could not save IBA tournament entries: ${saved.error.message}`);}
  const done=await client.from("iba_tournament_imports").update({import_state:"Succeeded",completed_at:importedAt,source_payload:{importType:"general-event-results",sourceEventId}}).eq("id",importId);
  if(done.error) throw new Error(`Could not complete IBA import history: ${done.error.message}`);
  return {eventId,importId,entriesUpserted:rows.length};
 } catch(error) { await client.from("iba_tournament_imports").update({import_state:"Failed",completed_at:new Date().toISOString(),warnings:[{message:error.message}]}).eq("id",importId); throw error; }
}