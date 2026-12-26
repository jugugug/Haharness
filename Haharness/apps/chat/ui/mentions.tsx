import { useLayoutEffect, useRef, useState } from 'react';
import { Schema, type Node as Doc } from 'prosemirror-model';
import { EditorState, TextSelection, Plugin } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { history, undo, redo, closeHistory } from 'prosemirror-history';
import { keymap } from 'prosemirror-keymap';
import { AtSign, ListChecks, Paperclip, Telescope, Puzzle } from 'lucide-react';
import type { Choice, Message } from '../src/desktop/protocol.js';
import type { Draft, DraftMention } from './drafts.js';

const schema = new Schema({nodes: {
  doc: {content: 'inline*', whitespace:'pre'},
  text: {group:'inline'},
  mention: {group:'inline', inline:true, atom:true, selectable:false,
    attrs:{choice:{}},
    leafText: n => '@' + n.attrs.choice.title,
    toDOM: n => ['span', {class:'mention', 'data-icon':n.attrs.choice.icon, title:n.attrs.choice.description}, n.attrs.choice.title]},
}});
function serialize(doc: Doc) {
  let text = '';
  const mentions: DraftMention[] = [];
  doc.forEach(n => {
    if (n.isText) text += n.text;
    else {
      const choice:Choice=n.attrs.choice;
      mentions.push({id:choice.id, offset:text.length, choice});
      text += '@' + choice.title;
    }
  });
  return {text,mentions};
}
function build(draft: Draft) {
  const parts: Doc[] = [];
  let i = 0;
  for (const m of draft.mentions ?? []) {
    const c = m.choice;
    if (!c || !draft.text.startsWith('@'+c.title,m.offset)) continue;
    if (m.offset > i) parts.push(schema.text(draft.text.slice(i,m.offset)));
    parts.push(schema.nodes.mention!.create({choice:c}));
    i = m.offset + c.title.length + 1;
  }
  if (i < draft.text.length) parts.push(schema.text(draft.text.slice(i)));
  const doc = schema.node('doc',null,parts);
  return EditorState.create({doc,selection:TextSelection.create(doc,doc.content.size),
    plugins:[history(),keymap({'Mod-z':undo,'Mod-y':redo,'Mod-Shift-z':redo}),
      new Plugin({filterTransaction: tr => !tr.docChanged || serialize(tr.doc).text.length <= 100000})]});
}

export function Question({user}: {user: { content: string; mentions?: Message['mentions'] | undefined; choices?: Message['choices'] | undefined }}) {
  const parts = [];
  let i = 0;
  for (const m of user.mentions ?? []) {
    const c = user.choices?.find(c=>c.id === m.id);
    if (!c || !user.content.startsWith('@'+c.title,m.offset)) continue;
    parts.push(user.content.slice(i,m.offset),<span key={m.offset} className="mention" data-icon={c.icon}
      title="发送时选择，仅限当次任务">{c.title}</span>);
    i = m.offset + c.title.length + 1;
  }
  return <>{parts}{user.content.slice(i)}</>;
}

interface Props {
  draft: Draft; disabled: boolean; files: boolean;
  input: React.RefObject<HTMLDivElement | null>; placeholder: string;
  open: React.RefObject<(() => void) | null>;
  update: (text:string,mentions:DraftMention[])=>void; add:(files:File[])=>void;
  submit:()=>void; last:string;
}
type Menu = {from:number; to:number; plus:boolean; matches:Choice[]; index:number; left:number; bottom:number};

export function Prompt(props:Props) {
  const host = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const editor = useRef<EditorView | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const [menu,show] = useState<Menu>();
  const latest = useRef(props);
  latest.current = props;
  const current = useRef<Menu | undefined>(undefined);
  const generation = useRef(0);
  const pending = useRef(false);
  const [failed,fail]=useState(false);
  function set(m?:Menu) { generation.current++; pending.current=false; current.current=m; show(m); }
  useLayoutEffect(()=>{
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest'});
  },[menu?.index]);
  function open(plus:boolean) {
    const view = editor.current;
    if (!view || latest.current.disabled) return;
    fail(false);
    const {selection,doc}=view.state;
    const {from,to}=selection;
    const query = plus ? '' : selection.empty && doc.textBetween(Math.max(0,from-48),from,'',' ').match(/@([^@\s]*)$/)?.[1];
    if (query === false || query === undefined) return set();
    set();
    const token=generation.current;
    pending.current=true;
    const display=(items:Choice[],error=false)=>{
      if (token!==generation.current || editor.current!==view || latest.current.disabled) return;
      fail(error);
      const matches=items.filter(c=>!latest.current.draft.mentions?.some(m=>m.id===c.id));
      if (!plus && !matches.length) return set();
      const caret=view.coordsAtPos(from);
      set({plus,matches,index:0,from:plus?from:from-query.length-1,to,
        left:Math.max(10,Math.min(window.innerWidth-266,plus?view.dom.getBoundingClientRect().left-4:caret.left)),
        bottom:Math.min(window.innerHeight-160,window.innerHeight-caret.top+7)});
    };
    // 仅在编辑器中显示最新查询。粘贴、失焦、撤销或切换草稿均可使旧响应失效。
    void window.chat.choices(query).then(items=>display(items),()=>display([],true));
  }
  function pick(index:number) {
    const m=current.current, view=editor.current;
    if (!m || !view || latest.current.disabled) return;
    const c=m.matches[index-(m.plus?2:0)];
    set();
    view.focus();
    if (m.plus && index===0) return picker.current?.click();
    if (m.plus && index===1) {
      view.dispatch(view.state.tr.insertText('@',m.from,m.to));
      return;
    }
    if (!c || (c.network && latest.current.files)) return;
    const tr=closeHistory(view.state.tr).replaceWith(m.from,m.to,schema.nodes.mention!.create({choice:c}));
    view.dispatch(tr.setSelection(TextSelection.create(tr.doc,m.from+1)).scrollIntoView());
    view.dispatch(closeHistory(view.state.tr));
  }
  useLayoutEffect(()=>{
    const view=new EditorView(host.current!,{
      state:build(props.draft),
      attributes:{role:'textbox','aria-multiline':'true','aria-label':'消息',class:'prompt',spellcheck:'false'},
      editable:()=>!latest.current.disabled,
      dispatchTransaction(this:EditorView,tr) {
        this.updateState(this.state.apply(tr));
        if (tr.docChanged) {
          const {text,mentions}=serialize(this.state.doc);
          latest.current.update(text,mentions);
          if (!this.composing) open(false);
        } else if (tr.selectionSet) set();
      },
      handleDOMEvents:{
        paste(view,event) {
          event.preventDefault();
          if (!latest.current.disabled && event.clipboardData) {
            const {files}=event.clipboardData;
            if (files.length) latest.current.add(Array.from(files));
            else view.dispatch(view.state.tr.insertText(event.clipboardData.getData('text/plain').replaceAll('\r\n','\n')).scrollIntoView());
          }
          set();
          return true;
        },
        drop:()=>true,
        compositionstart:()=>{set();return false;},
        compositionend:()=>{
          const token=generation.current;
          requestAnimationFrame(()=>{if(token===generation.current && view.hasFocus()) open(false);});
          return false;
        },
      },
      handleKeyDown(view,e) {
        if (e.isComposing || e.keyCode===229 || view.composing || latest.current.disabled) return false;
        if (pending.current) {
          if (e.key==='Escape') {set();return true;}
          if (e.key==='Enter'&&!e.shiftKey) return true;
        }
        const m=current.current;
        if (m) {
          const count=m.matches.length+(m.plus?2:0);
          if (e.key==='Escape') {set();return true;}
          if (e.key==='ArrowDown'||e.key==='ArrowUp') {
            set({...m,index:(m.index+count+(e.key==='ArrowDown'?1:-1))%count}); return true;
          }
          if ((e.key==='Enter'&&!e.shiftKey)||e.key==='Tab') {pick(m.index);return true;}
        }
        if (e.key==='ArrowUp'&&!view.state.doc.content.size&&latest.current.last) {
          view.dispatch(view.state.tr.insertText(latest.current.last));set();return true;
        }
        if (e.key==='Enter') {
          if (e.shiftKey) view.dispatch(view.state.tr.insertText('\n').scrollIntoView());
          else latest.current.submit();
          return true;
        }
        if (e.key==='Backspace'||e.key==='Delete') {
          const {from,empty,$from}=view.state.selection;
          const back=e.key==='Backspace';
          if(empty && (back?$from.nodeBefore:$from.nodeAfter)?.type.name==='mention') {
            view.dispatch(view.state.tr.delete(from-Number(back),from+Number(!back)));return true;
          }
        }
        return false;
      }
    });
    editor.current=view;
    props.input.current=view.dom as HTMLDivElement;
    props.open.current=()=>{view.focus(); if(current.current?.plus)set();else open(true);};
    const blur=()=>set();
    view.dom.addEventListener('blur',blur);
    const outside=(e:MouseEvent)=>{if(!(e.target as Element).closest('.mention-menu,.attach'))set();};
    document.addEventListener('mousedown',outside);
    return ()=>{generation.current++;view.dom.removeEventListener('blur',blur);document.removeEventListener('mousedown',outside);view.destroy(); editor.current=null; props.input.current=null;props.open.current=null;};
  },[]);
  useLayoutEffect(()=>{
    const view=editor.current!;
    const data=serialize(view.state.doc);
    if (data.text!==props.draft.text || JSON.stringify(data.mentions)!==JSON.stringify(props.draft.mentions??[])) {
      view.updateState(build(props.draft));set();
    }
    view.setProps({editable:()=>!props.disabled});
    view.dom.dataset.placeholder=props.draft.text?'':props.placeholder;
    if(props.disabled)set();
  },[props.draft,props.disabled,props.placeholder]);
  const items=menu && [...(menu.plus?[
    {key:'add',title:'文件或图片',icon:Paperclip,hint:'',disabled:false},
    {key:'mention',title:'提及',icon:AtSign,hint:'@',disabled:false}]:[]),
    ...menu.matches.map(c=>({key:'choice-'+c.id,title:c.title,icon:c.icon==='telescope'?Telescope:c.icon==='list-checks'?ListChecks:Puzzle,
      hint:c.network&&props.files?'请先移除文件':c.description,disabled:c.network&&props.files}))];
  return <>
    <input type="file" hidden multiple ref={picker} onChange={e=>{if(!props.disabled)props.add(Array.from(e.target.files??[]));e.target.value='';}}/>
    <div ref={host} className="prompt-host"/>
    {failed && <small role="status" className="error">暂时无法加载提及，请重新输入 @。</small>}
    {menu && <div ref={list} role="listbox" aria-label="添加到消息" className={menu.plus?"mention-menu plus":"mention-menu"} style={{bottom:menu.bottom,left:menu.left,maxHeight:Math.min(window.innerHeight*.45,window.innerHeight-menu.bottom-8)}}
      onMouseDown={e=>e.preventDefault()}>
      <small>{menu.plus?'添加到消息':'提及'}</small>
      {items?.map(({key,title,icon:Icon,hint,disabled},i)=><button key={key} role="option" disabled={disabled}
        aria-selected={menu.index===i} onMouseEnter={()=>set({...menu,index:i})} onClick={()=>pick(i)}>
        <Icon size={16}/><span>{title}{hint && <small>{hint}</small>}</span>
      </button>)}
    </div>}
  </>;
}
