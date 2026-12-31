import {createServer} from 'node:http';

/** Answers every turn of a Claude Code signed in nowhere with one short text, over the two response shapes it asks for, and
 * keeps what each turn asked for. */
export function claudeStandIn() {
  const turns:{body:string;model?:string;effort?:string}[]=[];
  const message={id:'msg_owned',type:'message',role:'assistant',model:'claude-owned',content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:1,output_tokens:1}};
  const events=(model:string)=>[{type:'message_start',message:{...message,model}},
    {type:'content_block_start',index:0,content_block:{type:'text',text:''}},
    {type:'content_block_delta',index:0,delta:{type:'text_delta',text:'owned reply'}},
    {type:'content_block_stop',index:0},
    {type:'message_delta',delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:2}},
    {type:'message_stop'}];
  const server=createServer((request,response)=>{
    let body='';request.on('data',chunk=>{body+=chunk;});request.on('end',()=>{
      if(request.url?.startsWith('/v1/messages') && !request.url.includes('count_tokens') && body.includes('"stream":true')) {
        const asked=JSON.parse(body);
        turns.push({body,model:asked.model,effort:asked.output_config?.effort});
        response.writeHead(200,{'content-type':'text/event-stream'});
        response.end(events(asked.model).map(event=>`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
      } else {
        response.writeHead(200,{'content-type':'application/json'});
        response.end(JSON.stringify({...message,content:[{type:'text',text:'owned reply'}],stop_reason:'end_turn',input_tokens:1}));
      }
    });
  });
  return {server,turns};
}
