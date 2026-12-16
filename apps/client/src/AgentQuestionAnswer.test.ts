import {expect,it} from 'vitest';
import {givenAnswers} from './AgentQuestionAnswer';

const color={question:'Which color?',multiple:false,options:[{label:'Red'},{label:'Green'}]};
const size={question:'Which size?',multiple:false,options:[{label:'Small'},{label:'Large'}]};

it('reads the answers Claude Code and Codex record, one per question in order',()=>{
  expect(givenAnswers('User has answered your questions: "Which color?"="Red", "Which size?"="Huge". You can now continue.',[color,size]))
    .toEqual([{question:'Which color?',answer:'Red'},{question:'Which size?',answer:'Huge'}]);
  const input=JSON.stringify({questions:[{id:'color',question:color.question},{id:'size',question:size.question}]});
  const result='{"answers":{"size":{"answers":["Small","user_note: tiny"]},"color":{"answers":["Green"]}}}';
  expect(givenAnswers(result,[color,size],input))
    .toEqual([{question:'Which color?',answer:'Green'},{question:'Which size?',answer:'Small, user_note: tiny'}]);
});
it('gives up, so the result shows as it is, when the text does not match the questions',()=>{
  expect(givenAnswers('User has answered your questions: "Other?"="Red".',[color])).toBeUndefined();
  expect(givenAnswers('User declined to answer questions',[color])).toBeUndefined();
  expect(givenAnswers('{"answers":{}}',[color])).toBeUndefined();
  expect(givenAnswers(undefined,[color])).toBeUndefined();
});
