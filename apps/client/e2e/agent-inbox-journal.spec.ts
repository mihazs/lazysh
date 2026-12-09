import {expect,test} from '@playwright/test';
import {openLocalizedApp} from './fixtures/localizedApp';

/** Outcomes a host's event journal recorded between two inbox polls are listed in order with a label each, keep their read state across a reload and open the agent that raised them. Runs in the phone and desktop projects. */
{
  test('Activity lists journal entries in order with their labels, keeps what was read after a reload and opens the original pane',async({page})=>{
    await openLocalizedApp(page,'en');
    await page.evaluate(async()=>{
      const {updateInbox,getInbox,parseInbox,isUnread}=await import('/src/notificationStore.ts');
      const {collectJournal,readJournal}=await import('/src/eventJournalInbox.ts');
      const {agentBoardSession}=await import('/src/test/agentBoardData.ts');
      const session={id:agentBoardSession,hostId:agentBoardSession,name:'Board host',connected:true};
      const journalId='b714333f-82b1-4ee0-a383-6fd6dc1eca01';
      const entry=(n:number,reason:string)=>({cursor:String(n),id:`0a3c6b3e-2f6e-4b7e-9c1a-${String(n).padStart(12,'0')}`,agent:'Codex',sessionId:`agent${n}`,project:'/srv/api',paneId:'%3',paneServer:null,reason,occurredAt:new Date(Date.now()-60000+n*1000).toISOString()});
      const page=(events:unknown[],nextAfter:string)=>({schemaVersion:1,journalId,events,nextAfter,hasMore:false,prunedThrough:'0',gap:false});
      updateInbox({rows:[],journals:{}});
      for(const reply of [page([],'0'),page([entry(1,'question'),entry(2,'approval'),entry(3,'interrupted'),entry(4,'completion')],'4')]){
        const read=await readJournal(async()=>reply,session,getInbox().journals[session.hostId]);
        await collectJournal(session,read!);
      }
      // A reload reads the stored inbox again; opening the first row marks only it read.
      updateInbox(parseInbox(JSON.parse(localStorage.getItem('lazysh.inbox.v1')!)));
      (window as unknown as {unread:number}).unread=getInbox().rows.filter(isUnread).length;
      (await import('/e2e/fixtures/inboxBoard.ts')).mountInboxBoard();
    });
    expect(await page.evaluate(()=>(window as unknown as {unread:number}).unread)).toBe(4);
    const rows=page.locator('.agent-board-fixture .notification-panel').getByRole('article');
    await expect(rows).toHaveCount(4);
    // Grouped by state, newest first in each: the blocker and the follow-up need the person, the finished run and the interruption are done.
    for(const [index,label] of ['Blocked, waiting for approval','Asked a follow-up question','Finished','Interrupted'].entries())await expect(rows.nth(index)).toContainText(label);
    await rows.filter({hasText:'Asked a follow-up question'}).getByRole('button',{name:'Open connected session'}).click();
    expect(await page.evaluate(()=>(window as unknown as {opened:{paneId:string}[]}).opened)).toMatchObject([{paneId:'%3'}]);
    await expect(rows).toHaveCount(3);
    await page.getByRole('checkbox',{name:'Show read'}).check();
    await expect(rows).toHaveCount(4);
    await expect(rows.filter({hasText:'Asked a follow-up question'})).toContainText('Read');
  });
}
