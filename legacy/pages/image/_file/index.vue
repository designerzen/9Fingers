<template>
  <section>
    <h1>Image {{ file }}!</h1>
   
    <h2 v-if="isProcessing">Please wait processing</h2>
    <h2 v-if="isUploading">Please wait uploading</h2>

    <div class="image">
      <img class="" :src="'/images/'+file" :alt="file">
    </div>

    <div class="vector" v-if="svg" v-html="svg"></div>

    <!-- :fixedBox="option.fixedBox"
      
      :outputSize="option.size"
      :outputType="option.outputType"
      :full="option.full"
      @realTime="realTime" 
    <vueCropper
      ref="cropper"
      :img="'/images/'+file"
      :info="true"
      :canMove="true"
      :canMoveBox="false"
      
      :canScale="true"
      />-->

  <div class="actions">
    <button @click="onConvertRequested">
      Convert this image to svg {{filter}}
    </button>
    <button :disabled="!svg" @click="onSaveAsSVG">
      Save this image to svg
    </button>
  </div>


  <div v-for="(option,index) in filters" :key="index">
    <label :for="option">{{option}}</label>
    <input class="radio" type="radio" :id="option" :value="option" v-model="filter">

    <!-- Fine tune for that specific filter -->
    <!-- {{options[option]}} -->
    <div v-if="filter===option" v-for="(setting,key) in options[option]" :key="key">
      {{key}}  {{setting}} {{getType( options[option][key] )}}

      <!-- convert setting into widget with type set... :value="setting" -->
      <input :type="getType( options[option][key])" v-model="options[option][key]">
    </div>


  </div>


    <code v-if="showingCode">{{svg}}</code>
    <button @click="showingCode=!showingCode">toggle code</button>
  <!-- {{options}} -->

  </section>
</template>

<script>
//import vueCropper from 'vue-cropper'


import { defaultOptions } from '../../../options';
//const defaultOptions = {};
const options = Object.assign({}, defaultOptions, {

});

export default {
  


/*
asyncData 	The most important key. It can be asynchronous and receives the context as argument. Please read the async data documentation to learn how it works.
fetch 	Used to fill the store before rendering the page. It's like the data method, except it doesn't set the component data. See the API Pages fetch documentation.
head 	Set specific <meta> tags for the current page. See API Pages head documentation.
layout 	Specify a layout defined in the layouts directory. See API Pages layout documentation.
transition 	Set a specific transition for the page. See API Pages transition.
scrollToTop 	Boolean (default: false). Specify if you want the page to scroll to the top before rendering the page. It's used for nested routes.
validate 	Validator function for dynamic routes.
middleware 	Set middleware for this page. The middleware will be called before rendering the page. See routes middleware.
*/

  // called every time before loading the component 
  async asyncData ({ params,app }) {

    // api/list
    const files = await app.$axios.$get('http://localhost:3000/api/list/images')
    const file = params.file

    return { 
      name: 'Convert',
      files:files.images,
      file,
      
      options,
      filter:'primitive',
      filters:[ "primitive","potrace", "imageTracer", "polyserver"]
    }

  },
  data(){
    return{
      svg:null,
      showingCode:false,
      isProcessing:false,
      isUploading:false
    }
  },
  methods:{

    getType(data){
      // test for the classics...
      if ( data === 'true' || data === 'false' || data === true || data === false)
      {
        return 'checkbox';
      }
      // is it a number?
      if ( !isNaN(data)  )
      {
        return 'number';
      }
      // switch (type)
      // {

      // }
      return 'string';
    },
    upload(file, name){
      this.isUploading = true;
      return this.$axios.$post(`/api/upload/${name}`).then( ()=>{
        this.isUploading = false;
      })
    },
    convertToSVG(file,type,style='primitive'){
      this.isProcessing = true;
      // export const STYLE_PRIMITIVE = "primitive";
      // export const STYLE_OUTLINE = "potrace";
      // export const STYLE_TRACED = "imageTracer";
      // export const STYLE_TRIANGULATE = "polyserver";
      return this.$axios.$post(`/api/convert/image/${file}/type/${type}/style/${style}`).then( (svg)=>{
        // svg is the returned body!
        this.svg = svg;
        this.isProcessing = false;

        // if we want to save it too?
      //   return this.upload(this.svg,name)
      // }).then( i =>{

      }).catch(error=>console.log('Failed to convert / save', error))
    },
    onConvertRequested(){
      console.log('Converting ', this.file,'to SVG');
      this.convertToSVG(this.file,'svg', this.filter);
    },
    onSaveAsSVG(){
      const filename = this.file;
      this.upload(this.svg,filename+'.svg');
    }
  },
  components:{
    //vueCropper
  }
//   fetch () {
//     // The `fetch` method is used to fill the store before rendering the page
//   },
//   head () {
//     // Set Meta Tags for this Page
//   }

}
</script>

<style scoped>
ul,li{
  margin:0;
  padding:0;
}
ul{
  list-style: none;
  
}
.radio{
  float:left;
}
</style>