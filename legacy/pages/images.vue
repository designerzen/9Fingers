<template>
  <section>
    <h1>{{ svgs.length }} Images</h1>
    <h2>{{ loading ? 'Loading' : 'Pick em'}}</h2>

    <!-- {{svgs.length}} - {{svgs}}
    <ul v-for="(svg,index) in svgs" :key="index">
      <li>{{svg}}</li>
    </ul> -->

    <ul class="reel">
      <li v-for="(file,index) in files" :key="index">

        <nuxt-link :to="'/image/'+file">
          <img :src="'/images/'+file" :alt="file">
        </nuxt-link>

        <!-- v-if="svgs[index]"  -->
        <div v-html="svgs[index]">

        </div>

        <!-- {{svgs[index]}} -->

        <button @click="onFileConversionRequested(file,index)">
          Convert {{file}} to svg
        </button>

      </li>
    </ul>

    <button @click="onConversionRequested('images')">
      Convert all these images to svg
    </button>

  </section>
</template>

<script>

import Vue from 'vue';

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
    const svgs = new Array(files.images.length).fill('');

    // now create none-empty array!

    return { 
      name: 'World',
      files:files.images,
      svgs,
      loading:false
    }
  },
  data(){
    return {
      style:'primitive',
      svgs:null,
      loading:true
    }
  },

  methods:{
    convertDirToSVG(dir,type='svg',style='primitive'){
      return this.$axios.$post(`http://localhost:3000/api/convert/dir/${dir}/type/${type}/style/${style}`).then( ()=>{
        // navigate to svg page...
      })
    },
    convertFileToSVG(file,type='svg',style='primitive'){
      // export const STYLE_PRIMITIVE = "primitive";
      // export const STYLE_OUTLINE = "potrace";
      // export const STYLE_TRACED = "imageTracer";
      // export const STYLE_TRIANGULATE = "polyserver";
      return this.$axios.$post(`/api/convert/image/${file}/type/${type}/style/${style}`)
    },
    // all!
    onConversionRequested(dir){

      const quantity = this.files.length;

      // loop me right round baby!
      this.files.forEach(async (file,index) => {

        // can we use asynch?  
        const progress = index / quantity;
        // 
        const svg = await this.convertFileToSVG(file,'svg',this.style)
        
        // 
        Vue.set(this.svgs,index,svg);
      });

      this.loading = false;

    },
    onFileConversionRequested(file,index){
      this.loading = true;
      // fire at will!
      this.convertFileToSVG(file,'svg',this.style).then( svg =>{
       
       // this will *not* trigger a re-render...       
        // this.svgs[index] = svg;
        Vue.set(this.svgs,index,svg);
        //this.svgs.$set(index,svg);
       
        console.log(index,'SVG ready',this.svgs[index]);

        this.loading = false;

        // this.$nextTick( () => {
        //   //console.log(index,'SVG visible',this.svgs);
          
        // })

      })
    }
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

</style>