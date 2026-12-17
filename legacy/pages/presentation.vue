
<template>

    <div class="presentation">
        <h1>{{ msg }}</h1>

        Links to all of the endpoints determined by the server...
        
    </div>

</template>

<script>
export default {
    name: 'presentation',
    data () {
        return {
            msg: 'Welcome to Your Vue.js App!'
        }
    }
}
</script>

<style scoped lang="scss">
    svg path {
        transition: d 195ms;
        //d: path("M2,5 C2,2 8,2 8,5");
    }
</style>