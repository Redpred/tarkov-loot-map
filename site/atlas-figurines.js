// The first four lists follow the handover conditions of the Prestige quest
// 6aad73e67a336545ed0657f3. Black Division and Labyrinth use exact item IDs.
export const FIGURINE_GROUPS=[
  {id:'scav',label:'SCAV玩偶',templates:[
    '655c66e40b2de553b618d4b8','655c67782a1356436041c9c5','68f261f6928cd23ddf0471fd',
    '68f260d7b84c6e1f8a09cffd','690c70a2a1461a01d605a1bd','655c673673a43e23e857aebd',
  ]},
  {id:'pmc',label:'PMC玩偶',templates:[
    '655c652d60d0ac437100fed7','697cddb414e932098005748d','6841b6b674a3c16f5e03d653',
    '68f11224197b61ffe703b16f','68f26161b84c6e1f8a09d001','68f26124b84c6e1f8a09cfff',
    '655c663a6689c676ce57af85','66572b8d80b1cd4b6a67847f',
  ]},
  {id:'trader',label:'商人玩偶',templates:[
    '68f2608301fb9de974058be6','68f25da3b84c6e1f8a09cffb','68f25faa22c8979ee308f4da',
    '68f25fdf928cd23ddf0471fb','68f25f1201fb9de974058be4','68f25eef19a2b503d70dc291',
    '68f25c64b2b53abd200b954f','68f25f3a5d977110860c3350','68f26063b2b53abd200b9553',
    '68f25eba19a2b503d70dc28f','68f25ce9b2b53abd200b9551',
  ]},
  {id:'boss',label:'BOSS玩偶',templates:[
    '66572c82ad599021091c6118','655c67ab0d37ca5135388f4b','655c669103999d3c810c025b',
    '66572be36a723f7f005a066e','66572cbdad599021091c611a',
  ]},
  {id:'black-division',label:'黑狐玩偶',templates:[
    '6ad9cce9e1f879d17605ca33','6ad9cd192b8132e9720f993a','6ad9cf0b5394c084310cac90',
  ]},
  {id:'labyrinth',label:'迷宫玩偶',mapId:'labyrinth',templates:[
    '679b9cce4e4ed4b3b40ae5c5','679b9d43597ba2ed120c3d44','679b9d4b3374fb14f40efe6d',
    '679b9d55708cfcb2060b9ae3','679b9d6390622daf9708da76',
  ]},
];

export const FIGURINE_GROUP_BY_TEMPLATE=new Map(FIGURINE_GROUPS.flatMap(group=>group.templates.map(tpl=>[tpl,group])));
